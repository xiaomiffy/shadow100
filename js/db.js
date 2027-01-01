/**
 * 影子练习 - 数据层 v3.3
 * 分类(categories) + 课程(lessons) + 录音(records)
 * 极简原生 IndexedDB：每个操作独立 openDB -> 事务 -> close
 */

const DB_NAME = 'shadow_db_v3';
const DB_VERSION = 2; // v2: 增加 categories 表

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      const tx = e.target.transaction;
      // lessons 表
      if (!db.objectStoreNames.contains('lessons')) {
        const s = db.createObjectStore('lessons', { keyPath: 'id', autoIncrement: true });
        s.createIndex('book_lesson', ['book', 'lesson'], { unique: false });
      } else {
        // v1 -> v2 迁移：放开 book_lesson 唯一约束（不同分类可有同册课号）
        try { tx.objectStore('lessons').deleteIndex('book_lesson'); } catch (err) {}
        tx.objectStore('lessons').createIndex('book_lesson', ['book', 'lesson'], { unique: false });
      }
      // records 表
      if (!db.objectStoreNames.contains('records')) {
        const s = db.createObjectStore('records', { keyPath: 'id', autoIncrement: true });
        s.createIndex('lessonId', 'lessonId', { unique: false });
      }
      // categories 表（v2 新增）
      if (!db.objectStoreNames.contains('categories')) {
        const s = db.createObjectStore('categories', { keyPath: 'id', autoIncrement: true });
        s.createIndex('name', 'name', { unique: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ========== 分类 ==========
async function addCategory(name) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('categories', 'readwrite');
    const req = tx.objectStore('categories').add({ name: name, time: Date.now() });
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function getAllCategories() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('categories', 'readonly');
    const req = tx.objectStore('categories').getAll();
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function findCategoryByName(name) {
  const cats = await getAllCategories();
  return cats.find(c => c.name === name) || null;
}

async function ensureCategory(name) {
  const existing = await findCategoryByName(name);
  if (existing) return existing;
  const id = await addCategory(name);
  return { id: id, name: name, time: Date.now() };
}

// ========== 课程 ==========
async function addLesson(lesson) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readwrite');
    const req = tx.objectStore('lessons').add(lesson);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function getLesson(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readonly');
    const req = tx.objectStore('lessons').get(id);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function getAllLessons() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readonly');
    const req = tx.objectStore('lessons').getAll();
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function getLessonsByCategory(catId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readonly');
    const req = tx.objectStore('lessons').index('book_lesson'); // 复用：先getAll再过滤
    const all = req.getAll();
    all.onsuccess = () => {
      const list = all.result.filter(l => (l.categoryId || 1) === catId);
      resolve(list);
      db.close();
    };
    all.onerror = () => { reject(all.error); db.close(); };
  });
}

async function deleteLesson(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    // 同一事务里删课程 + 它的所有录音
    const tx = db.transaction(['lessons', 'records'], 'readwrite');
    tx.objectStore('lessons').delete(id);
    const idx = tx.objectStore('records').index('lessonId');
    const cursorReq = idx.openCursor(IDBKeyRange.only(id));   // 只扫这一课的录音
    cursorReq.onsuccess = e => {
      const cursor = e.target.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => { resolve(); db.close(); };
    tx.onerror = () => { reject(tx.error); db.close(); };
  });
}

async function deleteCategory(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('categories', 'readwrite');
    const req = tx.objectStore('categories').delete(id);
    req.onsuccess = () => { resolve(); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

// ========== 录音 ==========
// record: { lessonId, attempt, blob?, duration, time, sentenceIndex?, peaks?, trimStart?, trimEnd? }
//   sentenceIndex：自动跟读逐句录音时写入，表示属于第几句（从 0 开始）；整课录音 / 旧记录没有这个字段
//   peaks：录音波形峰值数组（0..1，最多 WAVE_MAX_BUCKETS 个点）；旧记录没有这个字段，播放时会尝试补算
//   trimStart / trimEnd：去首尾静音后的保留区间（占整段录音的比例 0..1）；旧记录 / 未裁没有，按整段播放
async function addRecord(record) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readwrite');
    const req = tx.objectStore('records').add(record);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function getRecordsByLesson(lessonId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readonly');
    const idx = tx.objectStore('records').index('lessonId');
    const req = idx.getAll(IDBKeyRange.only(lessonId));
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function deleteRecord(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readwrite');
    const req = tx.objectStore('records').delete(id);
    req.onsuccess = () => { resolve(); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

// 清除某条录音的音频数据（释放空间），但保留 attempt/time/duration 等元数据，
// 这样练习统计（次数/时长/打卡）完全不受影响。
async function clearRecordBlob(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readwrite');
    const store = tx.objectStore('records');
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const rec = getReq.result;
      if (rec) {
        delete rec.blob;
        rec.exported = true; // 标记：音频已导出到文件，App内不再保留
        store.put(rec);
      }
    };
    getReq.onerror = () => reject(getReq.error);
    tx.oncomplete = () => { resolve(); db.close(); };
    tx.onerror = () => { reject(tx.error); db.close(); };
  });
}

// 清空全部（导入备份前用）
async function clearAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['categories', 'lessons', 'records'], 'readwrite');
    tx.objectStore('categories').clear();
    tx.objectStore('lessons').clear();
    tx.objectStore('records').clear();
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

// 保存导入的分类（带原id）
async function putCategory(cat) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('categories', 'readwrite');
    const req = tx.objectStore('categories').put(cat);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

// 批量写入课程的文本字段（生词 vocabText / 歌词 lyrics）
// updates = [{ id: 课程id, fields: { vocabText?: string, lyrics?: string } }]
// 在同一个事务里读出课程、只改指定字段再写回，要么全成功要么全不变，音频等其他字段原样保留。
async function saveLessonFields(updates) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readwrite');
    const store = tx.objectStore('lessons');
    updates.forEach(u => {
      const g = store.get(u.id);
      g.onsuccess = () => {
        const lesson = g.result;
        if (!lesson) return;
        Object.assign(lesson, u.fields);
        store.put(lesson);
      };
    });
    tx.oncomplete = () => { resolve(); db.close(); };
    tx.onerror = () => { reject(tx.error); db.close(); };
    tx.onabort = () => { reject(tx.error || new Error('保存失败')); db.close(); };
  });
}

// 给已有的课程（比如从备份恢复、语音丢失的课程）补回语音，只改语音字段，其余原样保留
async function saveLessonAudio(id, blob) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readwrite');
    const store = tx.objectStore('lessons');
    const g = store.get(id);
    g.onsuccess = () => {
      const lesson = g.result;
      if (!lesson) return;
      lesson.audioBlob = blob;
      lesson.audioUri = null;
      store.put(lesson);
    };
    tx.oncomplete = () => { resolve(); db.close(); };
    tx.onerror = () => { reject(tx.error); db.close(); };
    tx.onabort = () => { reject(tx.error || new Error('保存语音失败')); db.close(); };
  });
}

// 保存导入的课程（带原id）
async function putLesson(lesson) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lessons', 'readwrite');
    const req = tx.objectStore('lessons').put(lesson);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

// 保存导入的录音（带原id）
async function putRecord(record) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readwrite');
    const req = tx.objectStore('records').put(record);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

// ========== 统计 ==========
async function getStats() {
  const categories = await getAllCategories();
  const lessons = await getAllLessons();
  const db = await openDB();
  const records = await new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readonly');
    const req = tx.objectStore('records').getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  db.close();

  const countMap = {};
  records.forEach(r => {
    countMap[r.lessonId] = (countMap[r.lessonId] || 0) + 1;
  });

  return { categories, lessons, records, countMap };
}

// 流式备份/导出专用：逐条游标读取元数据，剔除课程音频二进制，
// 避免 getAll() 一次性把所有课程音频和录音读进内存。
async function getBackupMetadata() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['categories', 'lessons'], 'readonly');
    const out = { categories: [], lessons: [] };
    const scan = (storeName, key, strip) => {
      const req = tx.objectStore(storeName).openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return;
        const item = { ...cur.value };
        strip.forEach(k => { delete item[k]; });
        out[key].push(item);
        cur.continue();
      };
    };
    scan('categories', 'categories', []);
    scan('lessons', 'lessons', ['audioBlob']);
    tx.oncomplete = () => { db.close(); resolve(out); };
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error('读取失败')); };
  });
}

// 按自增主键分页读取录音（每批 limit 条），批与批之间可安全 await 写文件，
// 内存峰值只与单批大小有关，与录音总数无关。
async function getRecordsPage(afterId, limit) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readonly');
    const range = (afterId == null) ? null : IDBKeyRange.lowerBound(afterId, true);
    const req = tx.objectStore('records').getAll(range, limit);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}