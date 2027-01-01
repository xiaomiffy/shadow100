package com.shadow.english.plugins;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Debug;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxValue;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import ai.onnxruntime.TensorInfo;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * AI 发音评分原生插件（第 18 项）：完全离线，不联网、不新增权限。
 *
 * 1) importModel()：用系统文件选择器选本地模型包 .zip（约 355MB），
 *    流式解压到应用私有目录 files/ai-model，边写边算 SHA-256，
 *    与包内 manifest.json 校验一致后才替换旧模型；不把模型打进 APK。
 * 2) score({pcmBase64})：把 16kHz 单声道 int16 PCM 送进 ONNX Runtime 跑
 *    wav2vec2-espeak 音素模型，返回逐帧 token log 概率（base64 float32 小端），
 *    GOP / 分数聚合在 JS 侧（js/ai-score.js）完成。
 * 3) getStatus / deleteModel / getDiagnostics：模型包状态、删除、内存与耗时诊断。
 *
 * 模型只从用户本地导入；插件本身不发起任何网络请求。
 */
@CapacitorPlugin(name = "AiScore")
public class AiScore extends Plugin {

    private static final String MODEL_DIR = "ai-model";
    private static final String TMP_DIR = "ai-model.tmp";
    private static final String BACKUP_DIR = "ai-model.old";
    private static final String MODEL_FILE = "phonemes.onnx";
    private static final String VOCAB_FILE = "vocab.json";
    private static final String MANIFEST_FILE = "manifest.json";
    private static final String FORMAT = "shadow100-ai-model";
    private static final long MIN_MODEL_BYTES = 200L * 1024 * 1024;
    private static final long MAX_MODEL_BYTES = 600L * 1024 * 1024;
    private static final long EXPECTED_PACK_BYTES = 356L * 1024 * 1024;

    private ActivityResultLauncher<Intent> picker;
    private PluginCall pendingCall;

    private volatile boolean importing = false;
    private volatile int progress = 0;
    private volatile String phase = "";

    // ONNX Runtime 会话（加载一次复用；切换线程数或删除模型时释放）
    private final Object lock = new Object();
    private OrtEnvironment env;
    private OrtSession session;
    private int sessionThreads = 0;
    private long lastLoadMs = 0;
    private long lastScoreMs = 0;
    private Boolean runtimeOk = null;

    @Override
    public void load() {
        try {
            picker = bridge.registerForActivityResult(
                    new ActivityResultContracts.StartActivityForResult(),
                    result -> {
                        PluginCall call = pendingCall;
                        pendingCall = null;
                        if (call == null) return;
                        if (result.getResultCode() != Activity.RESULT_OK
                                || result.getData() == null || result.getData().getData() == null) {
                            JSObject ret = new JSObject();
                            ret.put("cancelled", true);
                            call.resolve(ret);
                            return;
                        }
                        final Uri uri = result.getData().getData();
                        bridge.execute(() -> processImport(uri, call));
                    });
        } catch (Exception e) {
            picker = null;
        }
    }

    // ---------- 状态 ----------

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Context ctx = getContext();
            File dir = new File(ctx.getFilesDir(), MODEL_DIR);
            File model = new File(dir, MODEL_FILE);
            File vocab = new File(dir, VOCAB_FILE);
            File manifestFile = new File(dir, MANIFEST_FILE);
            boolean installed = false;
            long size = 0;
            String modelSha = "";
            String vocabSha = "";
            long manifestSize = -1;
            if (model.isFile() && vocab.isFile() && manifestFile.isFile()) {
                try {
                    JSONObject man = new JSONObject(readSmall(manifestFile));
                    JSONObject files = man.optJSONObject("files");
                    if (FORMAT.equals(man.optString("format")) && files != null) {
                        JSONObject mf = files.optJSONObject(MODEL_FILE);
                        JSONObject vf = files.optJSONObject(VOCAB_FILE);
                        if (mf != null && vf != null) {
                            manifestSize = mf.optLong("size", -1);
                            modelSha = mf.optString("sha256", "");
                            vocabSha = vf.optString("sha256", "");
                            String actualVocab = sha256Hex(vocab);
                            installed = model.length() >= MIN_MODEL_BYTES
                                    && model.length() == manifestSize
                                    && actualVocab.equalsIgnoreCase(vocabSha);
                            size = installed ? model.length() : 0;
                        }
                    }
                } catch (Exception ignored) {
                    installed = false;
                }
            }
            ret.put("installed", installed);
            ret.put("sizeBytes", size);
            ret.put("modelSha256", installed ? modelSha : "");
            ret.put("vocabSha256", installed ? vocabSha : "");
            ret.put("runtimeAvailable", runtimeAvailable());
            ret.put("importing", importing);
            ret.put("progress", progress);
            ret.put("phase", phase);
            ret.put("sessionLoaded", session != null);
            ret.put("lastLoadMs", lastLoadMs);
            ret.put("lastScoreMs", lastScoreMs);
        } catch (Throwable t) {
            ret.put("installed", false);
            ret.put("error", cleanMsg(t));
        }
        call.resolve(ret);
    }

    // ---------- 导入模型包 ----------

    @PluginMethod
    public void importModel(PluginCall call) {
        if (importing) {
            call.reject("正在导入模型包，请稍候");
            return;
        }
        if (picker == null) {
            call.reject("文件选择器不可用，请重试");
            return;
        }
        if (pendingCall != null) {
            call.reject("已有正在进行的导入操作");
            return;
        }
        pendingCall = call;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/zip");
        intent.putExtra(Intent.EXTRA_MIME_TYPES,
                new String[]{"application/zip", "application/x-zip-compressed", "application/octet-stream"});
        try {
            picker.launch(intent);
        } catch (Exception e) {
            pendingCall = null;
            call.reject("无法打开文件选择器: " + cleanMsg(e));
        }
    }

    private void processImport(Uri uri, PluginCall call) {
        Context ctx = getContext();
        File root = ctx.getFilesDir();
        File tmp = new File(root, TMP_DIR);
        File dest = new File(root, MODEL_DIR);
        File backup = new File(root, BACKUP_DIR);
        importing = true;
        progress = 0;
        phase = "读取模型包";
        try {
            deleteRecursive(tmp);
            if (!tmp.exists() && !tmp.mkdirs()) throw new IOException("无法创建临时目录");
            boolean haveOld = new File(dest, MODEL_FILE).isFile();
            long need = MIN_MODEL_BYTES * 2 + 30L * 1024 * 1024 + (haveOld ? MIN_MODEL_BYTES * 2 : 0);
            long free = root.getUsableSpace();
            if (free < need) {
                throw new IOException("存储空间不足，至少需要约 " + (need / 1024 / 1024) + "MB 可用空间");
            }

            long total = querySize(ctx, uri);
            if (total <= 0) total = EXPECTED_PACK_BYTES;
            long copied = 0;
            long lastPctUpdate = 0;
            boolean hasModel = false, hasVocab = false, hasManifest = false;
            Map<String, String> digests = new HashMap<>();
            Map<String, Long> sizes = new HashMap<>();

            ContentResolver cr = ctx.getContentResolver();
            byte[] buf = new byte[1 << 20];
            try (InputStream raw = cr.openInputStream(uri)) {
                if (raw == null) throw new IOException("无法读取所选文件");
                try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(raw, 1 << 16))) {
                    ZipEntry entry;
                    while ((entry = zis.getNextEntry()) != null) {
                        if (entry.isDirectory()) continue;
                        String name = entry.getName();
                        int slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
                        String base = (slash >= 0 ? name.substring(slash + 1) : name).toLowerCase(Locale.ROOT);
                        if (!(base.equals(MODEL_FILE) || base.equals(VOCAB_FILE) || base.equals(MANIFEST_FILE))) {
                            continue;   // 忽略无关条目（README 等），不写盘
                        }
                        phase = "解压 " + base;
                        File out = new File(tmp, base);
                        MessageDigest md = MessageDigest.getInstance("SHA-256");
                        long written = 0;
                        try (OutputStream os = new FileOutputStream(out)) {
                            int n;
                            while ((n = zis.read(buf)) > 0) {
                                os.write(buf, 0, n);
                                md.update(buf, 0, n);
                                written += n;
                                copied += n;
                                if (written > MAX_MODEL_BYTES) throw new IOException("模型文件过大，不是有效的模型包");
                                if (copied - lastPctUpdate >= 2L * 1024 * 1024) {
                                    lastPctUpdate = copied;
                                    progress = (int) Math.min(99, copied * 100 / total);
                                }
                            }
                        }
                        digests.put(base, hex(md.digest()));
                        sizes.put(base, written);
                        if (base.equals(MODEL_FILE) && written >= MIN_MODEL_BYTES) hasModel = true;
                        if (base.equals(VOCAB_FILE) && written > 0) hasVocab = true;
                        if (base.equals(MANIFEST_FILE) && written > 0) hasManifest = true;
                    }
                }
            }

            if (!hasManifest) throw new IOException("不是有效的 Shadow100 AI 模型包（缺少 manifest.json）");
            if (!hasModel) throw new IOException("模型包不完整：缺少 phonemes.onnx 或文件过小");
            if (!hasVocab) throw new IOException("模型包不完整：缺少 vocab.json");

            phase = "校验模型包";
            JSONObject man = new JSONObject(readSmall(new File(tmp, MANIFEST_FILE)));
            if (!FORMAT.equals(man.optString("format"))) {
                throw new IOException("模型包格式不匹配（manifest.format 应为 " + FORMAT + "）");
            }
            JSONObject files = man.optJSONObject("files");
            if (files == null) throw new IOException("模型包 manifest 缺少文件清单");
            verifyFile(files, MODEL_FILE, sizes.get(MODEL_FILE), digests.get(MODEL_FILE));
            verifyFile(files, VOCAB_FILE, sizes.get(VOCAB_FILE), digests.get(VOCAB_FILE));
            JSONObject vocabJson = new JSONObject(readSmall(new File(tmp, VOCAB_FILE)));
            if (!vocabJson.has("<pad>")) throw new IOException("vocab.json 内容异常");

            phase = "安装模型包";
            progress = 99;
            synchronized (lock) {
                releaseSessionLocked();
                deleteRecursive(backup);
                if (dest.exists() && !dest.renameTo(backup)) {
                    deleteRecursive(dest);
                }
                if (!tmp.renameTo(dest)) {
                    if (backup.exists()) backup.renameTo(dest);
                    throw new IOException("无法写入模型目录（存储空间不足？）");
                }
                deleteRecursive(backup);
            }
            progress = 100;
            JSObject ret = new JSObject();
            ret.put("installed", true);
            ret.put("sizeBytes", new File(dest, MODEL_FILE).length());
            call.resolve(ret);
        } catch (Throwable t) {
            deleteRecursive(tmp);
            progress = 0;
            call.reject(cleanMsg(t));
        } finally {
            importing = false;
            phase = "";
        }
    }

    private void verifyFile(JSONObject files, String name, Long size, String digest) throws IOException {
        JSONObject f = files.optJSONObject(name);
        if (f == null) throw new IOException("模型包 manifest 缺少 " + name + " 的记录");
        long wantSize = f.optLong("size", -1);
        String wantSha = f.optString("sha256", "");
        if (size == null || size.longValue() != wantSize) {
            throw new IOException(name + " 大小与 manifest 不一致");
        }
        if (digest == null || !digest.equalsIgnoreCase(wantSha)) {
            throw new IOException(name + " 校验失败（SHA-256 不一致），模型包可能损坏");
        }
    }

    @PluginMethod
    public void deleteModel(PluginCall call) {
        if (importing) {
            call.reject("正在导入模型包，请稍后再试");
            return;
        }
        bridge.execute(() -> {
            try {
                File root = getContext().getFilesDir();
                synchronized (lock) {
                    releaseSessionLocked();
                    deleteRecursive(new File(root, MODEL_DIR));
                    deleteRecursive(new File(root, TMP_DIR));
                    deleteRecursive(new File(root, BACKUP_DIR));
                }
                lastLoadMs = 0;
                lastScoreMs = 0;
                call.resolve();
            } catch (Throwable t) {
                call.reject("删除模型失败: " + cleanMsg(t));
            }
        });
    }

    // ---------- 推理打分 ----------

    @PluginMethod
    public void score(PluginCall call) {
        final String pcmBase64 = call.getString("pcmBase64");
        if (pcmBase64 == null || pcmBase64.isEmpty()) {
            call.reject("缺少音频数据");
            return;
        }
        final Integer tOpt = call.getInt("threads", 0);
        final int wantThreads = tOpt == null ? 0 : Math.max(0, tOpt);
        bridge.execute(() -> {
            try {
                JSObject ret = new JSObject();
                synchronized (lock) {
                    if (!runtimeAvailable()) {
                        throw new IOException("当前设备不支持本地推理（缺少对应 CPU 架构的运行库）");
                    }
                    File model = new File(new File(getContext().getFilesDir(), MODEL_DIR), MODEL_FILE);
                    if (!model.isFile()) throw new IOException("尚未导入 AI 模型包");

                    byte[] pcmBytes;
                    try {
                        pcmBytes = Base64.decode(pcmBase64, Base64.DEFAULT);
                    } catch (IllegalArgumentException e) {
                        throw new IOException("音频数据格式错误");
                    }
                    int n = pcmBytes.length / 2;
                    if (n < 3200) throw new IOException("录音太短（至少 0.2 秒）");
                    if (n > 16000 * 60 * 2) throw new IOException("单次评分录音太长（最多 60 秒）");

                    long tAll = System.nanoTime();
                    long loadMs = 0;
                    if (session == null || (wantThreads > 0 && wantThreads != sessionThreads)) {
                        releaseSessionLocked();
                        long t0 = System.nanoTime();
                        OrtSession.SessionOptions so = new OrtSession.SessionOptions();
                        try {
                            so.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
                            if (wantThreads > 0) so.setIntraOpNumThreads(wantThreads);
                            session = ortEnv().createSession(model.getAbsolutePath(), so);
                        } finally {
                            so.close();
                        }
                        sessionThreads = wantThreads;
                        loadMs = (System.nanoTime() - t0) / 1_000_000L;
                        lastLoadMs = loadMs;
                    }

                    // int16 → float，再做模型输入特征归一化（减均值除标准差，与验证脚本一致）
                    float[] x = new float[n];
                    ByteBuffer bb = ByteBuffer.wrap(pcmBytes).order(ByteOrder.LITTLE_ENDIAN);
                    double mean = 0;
                    for (int i = 0; i < n; i++) {
                        x[i] = bb.getShort() / 32768.0f;
                        mean += x[i];
                    }
                    mean /= n;
                    double var = 0;
                    for (int i = 0; i < n; i++) {
                        double d = x[i] - mean;
                        var += d * d;
                    }
                    var /= n;
                    float inv = (float) (1.0 / Math.sqrt(var + 1e-7));
                    float mf = (float) mean;
                    for (int i = 0; i < n; i++) x[i] = (x[i] - mf) * inv;

                    long tInfer = System.nanoTime();
                    int T, V;
                    float[] flat;
                    try (OnnxTensor input = OnnxTensor.createTensor(ortEnv(), FloatBuffer.wrap(x), new long[]{1, n});
                         OrtSession.Result result = session.run(Collections.singletonMap("input_values", input))) {
                        OnnxValue ov = result.get(0);
                        if (!(ov instanceof OnnxTensor)) throw new IOException("模型输出格式异常");
                        OnnxTensor out = (OnnxTensor) ov;
                        TensorInfo info = out.getInfo();
                        long[] shape = info.getShape();
                        if (shape == null || shape.length != 3 || shape[0] != 1 || shape[1] <= 0 || shape[2] <= 0) {
                            throw new IOException("模型输出维度异常");
                        }
                        T = (int) shape[1];
                        V = (int) shape[2];
                        int count = T * V;
                        FloatBuffer fb = out.getFloatBuffer();
                        if (fb == null || fb.remaining() < count) throw new IOException("模型输出长度异常");
                        flat = new float[count];
                        fb.get(flat, 0, count);
                    }
                    ByteBuffer ob = ByteBuffer.allocate(flat.length * 4).order(ByteOrder.LITTLE_ENDIAN);
                    ob.asFloatBuffer().put(flat);
                    String b64 = Base64.encodeToString(ob.array(), Base64.NO_WRAP);
                    long inferMs = (System.nanoTime() - tInfer) / 1_000_000L;
                    long elapsedMs = (System.nanoTime() - tAll) / 1_000_000L;
                    lastScoreMs = inferMs;

                    ret.put("frames", T);
                    ret.put("vocab", V);
                    ret.put("logProbs", b64);
                    ret.put("inferMs", inferMs);
                    ret.put("elapsedMs", elapsedMs);
                    ret.put("loadMs", loadMs);
                    ret.put("threads", sessionThreads);
                }
                call.resolve(ret);
            } catch (Throwable t) {
                call.reject("AI 评分失败: " + cleanMsg(t));
            }
        });
    }

    @PluginMethod
    public void releaseModel(PluginCall call) {
        synchronized (lock) {
            releaseSessionLocked();
        }
        call.resolve();
    }

    // ---------- 诊断（真机测延迟 / 内存） ----------

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            Debug.MemoryInfo mi = new Debug.MemoryInfo();
            Debug.getMemoryInfo(mi);
            ret.put("totalPssKb", mi.getTotalPss());
            ret.put("dalvikPssKb", mi.dalvikPss);
            ret.put("nativePssKb", mi.nativePss);
            ret.put("otherPssKb", mi.otherPss);
            ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(info);
                ret.put("availMemMb", info.availMem / 1048576L);
                ret.put("totalMemMb", info.totalMem / 1048576L);
                ret.put("lowMemory", info.lowMemory);
            }
            ret.put("sessionLoaded", session != null);
            ret.put("threads", sessionThreads);
            ret.put("lastLoadMs", lastLoadMs);
            ret.put("lastScoreMs", lastScoreMs);
        } catch (Throwable t) {
            ret.put("error", cleanMsg(t));
        }
        call.resolve(ret);
    }

    // ---------- 内部工具 ----------

    private boolean runtimeAvailable() {
        if (runtimeOk != null) return runtimeOk;
        try {
            ortEnv();
            runtimeOk = true;
        } catch (Throwable t) {
            runtimeOk = false;
        }
        return runtimeOk;
    }

    private OrtEnvironment ortEnv() {
        if (env == null) env = OrtEnvironment.getEnvironment();
        return env;
    }

    private void releaseSessionLocked() {
        if (session != null) {
            try {
                session.close();
            } catch (Throwable ignored) {
            }
            session = null;
        }
        sessionThreads = 0;
    }

    private static long querySize(Context ctx, Uri uri) {
        Cursor c = null;
        try {
            c = ctx.getContentResolver().query(uri, new String[]{OpenableColumns.SIZE}, null, null, null);
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.SIZE);
                if (idx >= 0 && !c.isNull(idx)) return c.getLong(idx);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return -1;
    }

    private static String readSmall(File f) throws IOException {
        long len = f.length();
        if (len <= 0 || len > 4 * 1024 * 1024) throw new IOException("文件大小异常: " + f.getName());
        byte[] buf = new byte[(int) len];
        int off = 0;
        try (InputStream in = new java.io.FileInputStream(f)) {
            int n;
            while (off < buf.length && (n = in.read(buf, off, buf.length - off)) > 0) off += n;
        }
        return new String(buf, 0, off, StandardCharsets.UTF_8);
    }

    private static String sha256Hex(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[1 << 16];
        try (InputStream in = new java.io.FileInputStream(f)) {
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        return hex(md.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        // noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private static String cleanMsg(Throwable t) {
        String m = t == null ? "" : t.getMessage();
        if (m == null || m.trim().isEmpty()) m = t == null ? "未知错误" : t.getClass().getSimpleName();
        if (m.length() > 240) m = m.substring(0, 240) + "…";
        return m;
    }
}
