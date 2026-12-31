package com.shadow.english.plugins;

import android.media.AudioAttributes;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.SystemClock;
import android.webkit.WebView;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 蓝牙耳机 / 线控媒体键（第 16 项）：
 *  - 用系统 MediaSession 接住耳机按键（播放 / 暂停 / 上一句 / 下一句），
 *    再通过网页里的 window.__onMediaKey(action) 交给 app.js 处理
 *  - 网页层在主音频 play/pause/ended 时调用 setPlayback 同步播放状态，
 *    系统据此决定按键发给本应用，并更新停靠栏 / 通知里的歌曲信息
 *  - 不主动指定扬声器 / 蓝牙路由，断开蓝牙后由系统自动切回外放；
 *    不新增权限、不建前台服务
 */
@CapacitorPlugin(name = "MediaKeys")
public class MediaKeys extends Plugin {

    private MediaSession mediaSession;

    @Override
    public void load() {
        try {
            mediaSession = new MediaSession(getContext(), "Shadow100");
            mediaSession.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                    | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
            mediaSession.setPlaybackToLocal(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override public void onPlay() { dispatch("play"); }
                @Override public void onPause() { dispatch("pause"); }
                @Override public void onSkipToNext() { dispatch("next"); }
                @Override public void onSkipToPrevious() { dispatch("prev"); }
                @Override public void onStop() { dispatch("pause"); }
            });
            mediaSession.setActive(true);
            applyState(false, null, null);
        } catch (Exception e) {
            mediaSession = null;
        }
    }

    /** 网页主音频状态变化时同步给系统（playing: 是否在播；title/subtitle: 课程名/原声或跟读录音） */
    @PluginMethod
    public void setPlayback(final PluginCall call) {
        final boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", false));
        final String title = call.getString("title");
        final String subtitle = call.getString("subtitle");
        bridge.executeOnMainThread(() -> applyState(playing, title, subtitle));
        call.resolve();
    }

    private void applyState(boolean playing, String title, String subtitle) {
        if (mediaSession == null) return;
        if (title != null && !title.isEmpty()) {
            MediaMetadata.Builder mb = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST,
                            (subtitle != null && !subtitle.isEmpty()) ? subtitle : "影子100");
            mediaSession.setMetadata(mb.build());
        }
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
                | PlaybackState.ACTION_PLAY_PAUSE
                | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                | PlaybackState.ACTION_STOP;
        PlaybackState.Builder sb = new PlaybackState.Builder()
                .setActions(actions)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                        playing ? 0 : -1, 1.0f, SystemClock.elapsedRealtime());
        mediaSession.setPlaybackState(sb.build());
    }

    private void dispatch(final String action) {
        if (bridge == null || bridge.getWebView() == null) return;
        final WebView web = bridge.getWebView();
        web.post(() -> {
            try {
                web.evaluateJavascript(
                        "window.__onMediaKey && window.__onMediaKey('" + action + "')", null);
            } catch (Exception ignored) { }
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) { }
            mediaSession = null;
        }
        super.handleOnDestroy();
    }
}
