(function () {
  "use strict";

  var WORDS = window.WORDS || [];
  var TOPICS = window.TOPICS || [];
  var AUDIO_INDEX = window.AUDIO_INDEX || null;
  var BY_ID = {};
  var BY_WORD = {};
  WORDS.forEach(function (w) {
    BY_ID[w.id] = w;
    if (w.word) BY_WORD[String(w.word).toLowerCase()] = w;
  });

  var STORE_KEY = "ielts_vocab_v2";
  var LEGACY_STORE_KEY = "ielts_vocab_v1";
  var DAY = 24 * 60 * 60 * 1000;
  var SRS_INTERVALS = [1, 3, 7, 14, 30]; // 天
  var MASTER_LEVEL = 3; // 间隔达到 14 天视为已掌握
  var ROUND_SIZES = [10, 20, 40];
  var TYPE_META = {
    e2c: { name: "英 → 中", full: "看词选义", ratio: 0.3 },
    c2e: { name: "中 → 英", full: "看义选词", ratio: 0.18 },
    cloze: { name: "例句填空", full: "语境运用", ratio: 0.14 },
    syn: { name: "同义替换", full: "近义辨析", ratio: 0.12 },
    colloc: { name: "搭配选择", full: "搭配运用", ratio: 0.12 },
    spell: { name: "中 → 英拼写", full: "看义拼写", ratio: 0.08 },
    listen: { name: "听音拼写", full: "听音拼写", ratio: 0.06 },
  };
  var TYPE_ORDER = ["e2c", "c2e", "cloze", "syn", "colloc", "spell", "listen"];
  var LETTERS = ["A", "B", "C", "D"];
  var SPEAKER_SVG =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg>';

  var store = loadStore();
  var screen = "home";
  var round = null;
  var answered = false;
  var selectedIdx = -1;
  var typedAnswer = "";
  var lastResult = null;

  var view = document.getElementById("view");
  var backBtn = document.getElementById("backBtn");
  var topRight = document.getElementById("topRight");
  var toastEl = document.getElementById("toast");
  var toastTimer = null;

  /* ---------------- utils ---------------- */
  function $(sel, root) {
    return (root || document).querySelector(sel);
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function shuffle(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
    return a;
  }
  var CJK_STOP =
    "的地得了一不之等使或与和把被让给对向从到于以为所其此这那哪什么怎吗呢吧啊呀哦嗯些种个件条次层各类般地";
  function cjkSet(s) {
    var out = {};
    var m = String(s || "").match(/[\u4e00-\u9fff]/g) || [];
    m.forEach(function (ch) {
      if (CJK_STOP.indexOf(ch) === -1) out[ch] = true;
    });
    return out;
  }
  function cjkOverlap(a, b) {
    var n = 0;
    for (var k in a) if (b[k]) n += 1;
    return n;
  }
  function synList(w) {
    if (w && w.synInfo && w.synInfo.length) return w.synInfo;
    if (w && w.syn && w.syn.length) {
      return w.syn.map(function (s) {
        return { word: s };
      });
    }
    return [];
  }
  function sharedGloss(w, syn) {
    if (!w || !syn || !syn.cn) return "";
    var wchars = cjkSet(
      (w.cn || "") +
        " " +
        getSenses(w)
          .map(function (s) {
            return s.cn || "";
          })
          .join(" ")
    );
    var segs = String(syn.cn)
      .split(/[；;，,、]/)
      .map(function (x) {
        return x.trim();
      })
      .filter(Boolean);
    var best = "";
    var bestN = 0;
    segs.forEach(function (seg) {
      var n = cjkOverlap(cjkSet(seg), wchars);
      if (n > bestN) {
        bestN = n;
        best = seg;
      }
    });
    return best || syn.cn;
  }
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.hidden = true;
    }, 1900);
  }
  function fmtDuration(sec) {
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
  }
  function fmtDate(ts) {
    var d = new Date(ts);
    var p = function (n) {
      return (n < 10 ? "0" : "") + n;
    };
    return d.getMonth() + 1 + "月" + d.getDate() + "日 " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  var VOICE_WARNED = {};
  function getVoices() {
    if (!("speechSynthesis" in window)) return [];
    try {
      return window.speechSynthesis.getVoices() || [];
    } catch (e) {
      return [];
    }
  }
  if ("speechSynthesis" in window) {
    try {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.addEventListener("voiceschanged", function () {
        window.speechSynthesis.getVoices();
      });
    } catch (e) {}
  }
  function pickVoice(accent) {
    var lang = accent === "us" ? "en-us" : "en-gb";
    var voices = getVoices();
    var exact = voices.filter(function (v) {
      return (
        String(v.lang || "")
          .replace("_", "-")
          .toLowerCase() === lang
      );
    });
    if (!exact.length) return null;
    var local = exact.filter(function (v) {
      return v.localService;
    });
    return local[0] || exact[0];
  }
  var audioCtx = null;
  var audioBuffers = {};
  var audioLoading = {};
  var activeAudioSource = null;
  var audioPlayToken = 0;

  function getAudioCtx() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) {
      try {
        audioCtx = new AC();
      } catch (e) {
        audioCtx = null;
      }
    }
    return audioCtx;
  }
  function unlockAudio() {
    var ctx = getAudioCtx();
    if (ctx && ctx.state === "suspended") {
      try {
        ctx.resume();
      } catch (e) {}
    }
  }
  try {
    document.addEventListener("pointerdown", unlockAudio, { passive: true });
    document.addEventListener("touchstart", unlockAudio, { passive: true });
    document.addEventListener("keydown", unlockAudio, { passive: true });
  } catch (e) {}
  function localAudioInfo(wordId, accent) {
    if (!AUDIO_INDEX || !AUDIO_INDEX[accent]) return null;
    var arr = AUDIO_INDEX[accent][wordId];
    if (!arr || arr.length < 3) return null;
    return { chunk: arr[0], start: arr[1], dur: arr[2] };
  }
  function loadAudioBuffer(accent, chunk) {
    var key = accent + ":" + chunk;
    if (audioBuffers[key]) return Promise.resolve(audioBuffers[key]);
    if (audioLoading[key]) return audioLoading[key];
    var ctx = getAudioCtx();
    if (!ctx) return Promise.reject(new Error("no audio context"));
    var url = "audio/" + accent + "/" + chunk + ".m4a";
    audioLoading[key] = fetch(url)
      .then(function (res) {
        if (!res.ok) throw new Error("audio " + res.status);
        return res.arrayBuffer();
      })
      .then(function (ab) {
        return new Promise(function (resolve, reject) {
          var settled = false;
          var done = function (buf) {
            if (settled) return;
            settled = true;
            audioBuffers[key] = buf;
            audioLoading[key] = null;
            resolve(buf);
          };
          var fail = function (err) {
            if (settled) return;
            settled = true;
            audioLoading[key] = null;
            reject(err || new Error("decode failed"));
          };
          try {
            var p = ctx.decodeAudioData(ab, done, fail);
            if (p && p.then) p.then(done, fail);
          } catch (e) {
            fail(e);
          }
        });
      })
      .catch(function (err) {
        audioLoading[key] = null;
        throw err;
      });
    return audioLoading[key];
  }
  function stopLocalAudio() {
    audioPlayToken += 1;
    if (activeAudioSource) {
      try {
        activeAudioSource.stop();
      } catch (e) {}
      activeAudioSource = null;
    }
  }
  function stopAllAudio() {
    stopLocalAudio();
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (e) {}
    }
  }
  function playLocalAudio(wordId, accent) {
    var info = localAudioInfo(wordId, accent);
    if (!info) return false;
    var ctx = getAudioCtx();
    if (!ctx) return false;
    try {
      if (ctx.state === "suspended") ctx.resume();
    } catch (e) {}
    stopLocalAudio();
    var token = audioPlayToken;
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (e) {}
    }
    loadAudioBuffer(accent, info.chunk)
      .then(function (buf) {
        if (token !== audioPlayToken) return;
        if (!buf) throw new Error("empty audio");
        var src = ctx.createBufferSource();
        src.buffer = buf;
        if (ctx.createGain) {
          var gain = ctx.createGain();
          gain.gain.value = 1;
          src.connect(gain);
          gain.connect(ctx.destination);
        } else {
          src.connect(ctx.destination);
        }
        activeAudioSource = src;
        var offset = Math.min(Math.max(0, info.start), Math.max(0, buf.duration - 0.02));
        var dur = Math.max(0.05, info.dur) + 0.03;
        try {
          src.start(0, offset, dur);
        } catch (e) {
          src.start(0, offset);
        }
        src.onended = function () {
          if (activeAudioSource === src) activeAudioSource = null;
        };
      })
      .catch(function () {
        if (token !== audioPlayToken) return;
        var w = BY_ID[wordId];
        ttsSpeak(w ? w.word : wordId, accent);
      });
    return true;
  }
  function ttsSpeak(text, accent) {
    if (!("speechSynthesis" in window)) {
      toast("当前浏览器不支持朗读，请检查浏览器或系统语音设置");
      return;
    }
    try {
      var synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) synth.cancel();
      var isUS = accent === "us";
      var u = new SpeechSynthesisUtterance(text);
      u.lang = isUS ? "en-US" : "en-GB";
      var voices = getVoices();
      var voice = pickVoice(accent);
      if (!voice) {
        voice = voices.filter(function (v) {
          return /^en/i.test(String(v.lang || ""));
        })[0];
      }
      if (voice) {
        u.voice = voice;
      } else if (voices.length) {
        var key = isUS ? "us" : "uk";
        if (!VOICE_WARNED[key]) {
          VOICE_WARNED[key] = true;
          toast((isUS ? "美音" : "英音") + "语音包缺失，已使用系统默认发音");
        }
      }
      u.rate = 0.9;
      u.onerror = function (ev) {
        if (ev && ev.error && ev.error !== "canceled" && ev.error !== "interrupted") {
          toast("朗读失败，请检查系统音量或媒体设置");
        }
      };
      synth.speak(u);
    } catch (e) {
      toast("朗读失败，请检查系统音量或媒体设置");
    }
  }
  function speak(text, accent) {
    var key = String(text || "").trim().toLowerCase();
    var w = BY_WORD[key];
    if (w && playLocalAudio(w.id, accent)) return;
    ttsSpeak(text, accent);
  }
  function copyText(text, okMsg) {
    var done = function () {
      toast(okMsg || "已复制");
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {
        fallbackCopy(text) && done();
      });
    } else if (fallbackCopy(text)) {
      done();
    } else {
      toast("复制失败，请手动长按选择");
    }
  }
  function fallbackCopy(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) {
      return false;
    }
  }

  /* ---------------- storage ---------------- */
  function defaultStore() {
    return {
      rounds: [],
      wrongBook: {},
      seen: {},
      srs: {},
      confusions: {},
      progress: null,
      settings: { roundSize: 20, examMode: false },
    };
  }
  function normalizeStore(d) {
    d = d && typeof d === "object" ? d : {};
    var out = defaultStore();
    out.rounds = Array.isArray(d.rounds) ? d.rounds : [];
    out.wrongBook = d.wrongBook && typeof d.wrongBook === "object" ? d.wrongBook : {};
    out.seen = d.seen && typeof d.seen === "object" ? d.seen : {};
    out.srs = d.srs && typeof d.srs === "object" ? d.srs : {};
    out.confusions =
      d.confusions && typeof d.confusions === "object" ? d.confusions : {};
    out.progress =
      d.progress &&
      typeof d.progress === "object" &&
      d.progress.round &&
      Array.isArray(d.progress.round.questions) &&
      d.progress.round.questions.length
        ? d.progress
        : null;
    var rs = d.settings && +d.settings.roundSize;
    out.settings = {
      roundSize: ROUND_SIZES.indexOf(rs) !== -1 ? rs : 20,
      examMode: !!(d.settings && d.settings.examMode),
    };
    return out;
  }
  function migrateLegacy(d) {
    var out = normalizeStore(d);
    var now = Date.now();
    Object.keys(out.wrongBook).forEach(function (id) {
      if (!BY_ID[id] || out.srs[id]) return;
      var info = out.wrongBook[id] || {};
      out.srs[id] = {
        level: info.mastered ? MASTER_LEVEL : 0,
        due: info.mastered ? now + 7 * DAY : info.nextTs || now,
        last: info.lastTs || 0,
        lapses: info.n || 0,
        reps: info.right || 0,
      };
    });
    return out;
  }
  function loadStore() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) return normalizeStore(JSON.parse(raw));
      var legacy = localStorage.getItem(LEGACY_STORE_KEY);
      if (legacy) return migrateLegacy(JSON.parse(legacy));
    } catch (e) {}
    return defaultStore();
  }
  function saveStore() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch (e) {}
  }
  function isMastered(id) {
    var rec = store.srs[id];
    if (rec) return rec.level >= MASTER_LEVEL;
    var wb = store.wrongBook[id];
    return !!(wb && wb.mastered);
  }
  function wrongEntries() {
    var out = [];
    Object.keys(store.wrongBook).forEach(function (id) {
      if (BY_ID[id]) out.push({ word: BY_ID[id], info: store.wrongBook[id] });
    });
    return out;
  }
  function wrongTodoCount() {
    return wrongEntries().filter(function (x) {
      return !isMastered(x.word.id);
    }).length;
  }
  function recordAnswer(word, isCorrect, qtype) {
    var now = Date.now();
    store.seen[word.id] = now;
    var rec = store.srs[word.id];
    if (!rec) rec = { level: -1, due: 0, last: 0, lapses: 0, reps: 0 };
    if (qtype) rec.lastType = qtype;
    if (!isCorrect) {
      rec.level = -1;
      rec.lapses = (rec.lapses || 0) + 1;
      rec.reps = 0;
      rec.last = now;
      rec.due = now + 10 * 60 * 1000;
      store.srs[word.id] = rec;
      var wb = store.wrongBook[word.id];
      store.wrongBook[word.id] = {
        n: ((wb && wb.n) || 0) + 1,
        right: 0,
        mastered: false,
        lastTs: now,
        nextTs: rec.due,
      };
    } else {
      rec.level = Math.min(rec.level >= 0 ? rec.level + 1 : 0, SRS_INTERVALS.length - 1);
      rec.reps = (rec.reps || 0) + 1;
      rec.last = now;
      rec.due = now + SRS_INTERVALS[rec.level] * DAY;
      store.srs[word.id] = rec;
      var wb2 = store.wrongBook[word.id];
      if (wb2 && !wb2.mastered) {
        wb2.right = (wb2.right || 0) + 1;
        wb2.lastTs = now;
        wb2.nextTs = rec.due;
        if (rec.level >= MASTER_LEVEL) wb2.mastered = true;
      }
    }
    saveStore();
  }
  function dueWords(limit) {
    var now = Date.now();
    var out = [];
    Object.keys(store.srs).forEach(function (id) {
      var w = BY_ID[id];
      var rec = store.srs[id];
      if (w && rec && (rec.due || 0) <= now) out.push({ word: w, rec: rec });
    });
    out.sort(function (a, b) {
      var aw = store.wrongBook[a.word.id] && !isMastered(a.word.id) ? 1 : 0;
      var bw = store.wrongBook[b.word.id] && !isMastered(b.word.id) ? 1 : 0;
      if (aw !== bw) return bw - aw;
      return (a.rec.due || 0) - (b.rec.due || 0);
    });
    var words = out.map(function (x) {
      return x.word;
    });
    return limit ? words.slice(0, limit) : words;
  }
  function dueCount() {
    return dueWords().length;
  }
  function isNewWord(w) {
    return !store.seen[w.id];
  }
  function newWordCount() {
    return WORDS.filter(isNewWord).length;
  }
  function dayKey(ts) {
    var d = new Date(ts);
    var p = function (n) {
      return (n < 10 ? "0" : "") + n;
    };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  function studyStreak() {
    var days = {};
    store.rounds.forEach(function (r) {
      if (r && r.ts) days[dayKey(r.ts)] = true;
    });
    var d = new Date();
    if (!days[dayKey(d.getTime())]) {
      d.setDate(d.getDate() - 1);
      if (!days[dayKey(d.getTime())]) return 0;
    }
    var count = 0;
    while (days[dayKey(d.getTime())]) {
      count += 1;
      d.setDate(d.getDate() - 1);
    }
    return count;
  }
  function fmtDue(ts) {
    if (!ts) return "待安排";
    if (ts <= Date.now()) return "已到期";
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var dd = new Date(ts);
    var dueDay = new Date(dd.getFullYear(), dd.getMonth(), dd.getDate()).getTime();
    var diff = Math.round((dueDay - today) / DAY);
    if (diff <= 0) return "今天";
    if (diff === 1) return "明天";
    return diff + " 天后";
  }
  function confusionPairs() {
    var out = [];
    var data = store.confusions || {};
    Object.keys(data).forEach(function (targetId) {
      if (!BY_ID[targetId]) return;
      Object.keys(data[targetId] || {}).forEach(function (otherId) {
        if (!BY_ID[otherId] || otherId === targetId) return;
        var n = data[targetId][otherId] || 0;
        if (n > 0) out.push({ targetId: targetId, otherId: otherId, n: n });
      });
    });
    out.sort(function (a, b) {
      return b.n - a.n;
    });
    return out;
  }
  function normAnswer(s) {
    return String(s || "")
      .trim()
      .toLowerCase()
      .replace(/[’]/g, "'")
      .replace(/\s+/g, " ");
  }

  /* ---------------- mastery & difficulty ---------------- */
  function bandFor(rate) {
    if (rate >= 0.95) return { range: "8.0–8.5", level: "优秀", label: "词汇掌握很扎实，继续保持" };
    if (rate >= 0.85) return { range: "7.5–8.0", level: "良好", label: "高频词掌握良好，保持住" };
    if (rate >= 0.75) return { range: "7.0–7.5", level: "中等偏上", label: "核心词基本过关，继续补盲区" };
    if (rate >= 0.6) return { range: "6.5–7.0", level: "中等", label: "基础不错，难词还需巩固" };
    if (rate >= 0.45) return { range: "6.0–6.5", level: "待提升", label: "常见词还需多复习巩固" };
    return { range: "5.0–6.0", level: "需巩固", label: "高频词还需系统过一轮" };
  }
  function roundBand(r) {
    if (r && r.bandRange) return r.bandRange;
    if (r && r.band && /^[0-9]/.test(String(r.band))) return r.band;
    return bandFor((r && r.scoreRate) || 0).range;
  }
  function roundLevel(r) {
    if (r && r.level) return r.level;
    var b = r && r.band ? String(r.band) : "";
    if (b && !/^[0-9]/.test(b)) return b;
    return bandFor((r && r.scoreRate) || 0).level;
  }
  function roundLevelLabel(r) {
    if (r && r.levelLabel) return r.levelLabel;
    if (r && r.bandLabel && !/^[0-9≥<]/.test(String(r.bandLabel))) return r.bandLabel;
    return bandFor((r && r.scoreRate) || 0).label;
  }
  function pickTierTargets(n) {
    n = n || 20;
    var recent = store.rounds.slice(-3);
    var ratios;
    var hint;
    if (!recent.length) {
      ratios = [0.4, 0.4, 0.2];
      hint = "首次测评，难度适中";
    } else {
      var avg =
        recent.reduce(function (s, r) {
          return s + (r.scoreRate || 0);
        }, 0) / recent.length;
      if (avg >= 0.85) {
        ratios = [0.15, 0.4, 0.45];
        hint = "最近正确率较高，本轮难度上调";
      } else if (avg >= 0.65) {
        ratios = [0.3, 0.45, 0.25];
        hint = "最近表现稳定，难度适中";
      } else if (avg >= 0.5) {
        ratios = [0.4, 0.4, 0.2];
        hint = "难度适中，先打牢高频词";
      } else {
        ratios = [0.55, 0.3, 0.15];
        hint = "最近偏吃力，本轮以基础高频词为主";
      }
    }
    var t1 = Math.round(n * ratios[0]);
    var t2 = Math.round(n * ratios[1]);
    var t3 = Math.max(0, n - t1 - t2);
    return { 1: t1, 2: t2, 3: t3, hint: hint };
  }

  /* ---------------- question building ---------------- */
  var RATIOS_CASUAL = { e2c: 0.34, c2e: 0.22, cloze: 0.16, syn: 0.14, colloc: 0.14 };
  var RATIOS_EXAM = {
    e2c: 0.3,
    c2e: 0.18,
    cloze: 0.14,
    syn: 0.12,
    colloc: 0.12,
    spell: 0.08,
    listen: 0.06,
  };
  function typePlan(n, includeSpelling) {
    var ratios = includeSpelling ? RATIOS_EXAM : RATIOS_CASUAL;
    var order = TYPE_ORDER.filter(function (t) {
      return (ratios[t] || 0) > 0;
    });
    var raw = order.map(function (t, i) {
      var v = n * ratios[t];
      return { index: i, base: Math.floor(v), rem: v - Math.floor(v) };
    });
    var plan = raw.map(function (x) {
      return x.base;
    });
    var sum = plan.reduce(function (s, x) {
      return s + x;
    }, 0);
    raw
      .slice()
      .sort(function (a, b) {
        return b.rem - a.rem;
      })
      .forEach(function (x) {
        if (sum < n) {
          plan[x.index] += 1;
          sum += 1;
        }
      });
    var out = [];
    plan.forEach(function (cnt, i) {
      for (var k = 0; k < cnt; k++) out.push(order[i]);
    });
    return shuffle(out);
  }

  function candidateWords(w, opts) {
    opts = opts || {};
    var exclude = opts.exclude || [];
    var pool = WORDS.filter(function (x) {
      return x.word !== w.word && exclude.indexOf(x.word) === -1 && exclude.indexOf(x.id) === -1;
    });
    if (pool.length < 3) pool = WORDS.filter(function (x) {
      return x.word !== w.word;
    });
    var same = pool.filter(function (x) {
      return x.pos === w.pos;
    });
    if (same.length >= 3) pool = same;
    var scored = pool.map(function (x) {
      var s = (x.diff === w.diff ? 0 : 1.2) + Math.abs(x.word.length - w.word.length) * 0.08 + Math.random() * 1.6;
      return { x: x, s: s };
    });
    scored.sort(function (a, b) {
      return a.s - b.s;
    });
    return scored.map(function (o) {
      return o.x;
    });
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  function parseColloc(w) {
    if (!w) return null;
    var list = [];
    if (Array.isArray(w.phrases) && w.phrases.length) list = w.phrases.slice();
    else if (w.phrase) list = [w.phrase];
    var re = new RegExp(
      "\\b" + escapeRegExp(String(w.word || "")) + "(?:s|es|ed|d|ing|ly|er|est)?\\b",
      "i"
    );
    for (var k = 0; k < list.length; k++) {
      var item = list[k];
      var en = "";
      var cn = "";
      if (typeof item === "string") {
        var parts = item.split("=");
        en = (parts[0] || "").trim();
        cn = parts.slice(1).join("=").trim();
      } else if (item && item.en) {
        en = String(item.en).trim();
        cn = String(item.cn || "").trim();
      }
      if (!en || !re.test(en)) continue;
      var blanked = en.replace(re, "______");
      return { text: blanked, full: en, cn: cn || w.cn || "" };
    }
    return null;
  }
  function canType(w, t) {
    if (!w) return false;
    if (t === "syn") return synList(w).length > 0;
    if (t === "cloze") return !!(w.blank_en && w.blank_en.indexOf("______") !== -1);
    if (t === "colloc") return !!parseColloc(w);
    return true;
  }
  function altReviewType(w, t) {
    var map = {
      e2c: "c2e",
      c2e: "e2c",
      cloze: "c2e",
      syn: "e2c",
      colloc: "e2c",
      spell: "listen",
      listen: "spell",
    };
    var alt = map[t];
    return alt && canType(w, alt) ? alt : t;
  }
  function forceDistractor(options, correctText, type, forcedOther) {
    if (!forcedOther || forcedOther.word === correctText) return options;
    if (type === "e2c" && forcedOther.cn === correctText) return options;
    var text = type === "e2c" ? forcedOther.cn : forcedOther.word;
    if (!text) return options;
    for (var i = 0; i < options.length; i++) {
      if (options[i].text === text) return options;
    }
    for (var j = options.length - 1; j >= 0; j--) {
      if (!options[j].correct) {
        options[j] = { text: text, correct: false, refId: forcedOther.id };
        return options;
      }
    }
    return options;
  }

  function buildQuestion(w, type, forcedOther) {
    if (type === "spell" || type === "listen") {
      return { word: w, type: type, input: true, answer: w.word };
    }
    if (type === "syn" && !synList(w).length) {
      return buildQuestion(w, "c2e", forcedOther);
    }
    if (type === "colloc" && !parseColloc(w)) {
      return buildQuestion(w, "e2c", forcedOther);
    }
    if (type === "cloze" && (!w.blank_en || w.blank_en.indexOf("______") === -1)) {
      return buildQuestion(w, "e2c", forcedOther);
    }
    var options = [];
    var correctText = "";
    var chosenSyn = null;
    if (type === "e2c") {
      correctText = w.cn;
      var used = [w.cn];
      candidateWords(w).forEach(function (x) {
        if (options.length < 3 && used.indexOf(x.cn) === -1 && x.cn !== w.cn) {
          used.push(x.cn);
          options.push({ text: x.cn, correct: false, refId: x.id });
        }
      });
      if (options.length < 3) {
        WORDS.forEach(function (x) {
          if (options.length < 3 && used.indexOf(x.cn) === -1) {
            used.push(x.cn);
            options.push({ text: x.cn, correct: false, refId: x.id });
          }
        });
      }
      options.push({ text: correctText, correct: true, refId: w.id });
    } else if (type === "syn") {
      var syns = synList(w);
      var pickables = syns.filter(function (x) {
        return x.pick !== false;
      });
      if (!pickables.length) pickables = syns;
      chosenSyn = pickables[Math.floor(Math.random() * pickables.length)];
      correctText = chosenSyn.word;
      var excludeSyn = [w.word, correctText].concat(
        w.syn || [],
        syns.map(function (x) {
          return x.word;
        })
      );
      var wcnSet = cjkSet(w.cn);
      candidateWords(w, { exclude: excludeSyn }).forEach(function (x) {
        if (options.length < 3 && excludeSyn.indexOf(x.word) === -1) {
          if (cjkOverlap(cjkSet(x.cn), wcnSet) >= 2) return;
          excludeSyn.push(x.word);
          options.push({ text: x.word, correct: false, refId: x.id });
        }
      });
      if (options.length < 3) {
        WORDS.forEach(function (x) {
          if (options.length < 3 && excludeSyn.indexOf(x.word) === -1) {
            if (cjkOverlap(cjkSet(x.cn), wcnSet) >= 2) return;
            excludeSyn.push(x.word);
            options.push({ text: x.word, correct: false, refId: x.id });
          }
        });
      }
      options.push({ text: correctText, correct: true, refId: null });
    } else {
      // c2e / cloze / colloc: options are English head words
      correctText = w.word;
      var excludeHead = [w.word].concat(w.syn || []);
      candidateWords(w, { exclude: excludeHead }).forEach(function (x) {
        if (options.length < 3 && excludeHead.indexOf(x.word) === -1) {
          excludeHead.push(x.word);
          options.push({ text: x.word, correct: false, refId: x.id });
        }
      });
      if (options.length < 3) {
        WORDS.forEach(function (x) {
          if (options.length < 3 && excludeHead.indexOf(x.word) === -1) {
            excludeHead.push(x.word);
            options.push({ text: x.word, correct: false, refId: x.id });
          }
        });
      }
      options.push({ text: correctText, correct: true, refId: w.id });
    }
    options = forceDistractor(options, correctText, type, forcedOther);
    options = shuffle(options);
    var correctIndex = 0;
    options.forEach(function (o, i) {
      if (o.correct) correctIndex = i;
    });
    var q = { word: w, type: type, options: options, correctIndex: correctIndex };
    if (type === "syn") q.synAnswer = chosenSyn;
    if (type === "colloc") q.colloc = parseColloc(w);
    return q;
  }

  function assignQuestions(words, types) {
    var pool = shuffle(words);
    var out = [];
    types.forEach(function (t) {
      var idx = -1;
      var i;
      for (i = 0; i < pool.length; i++) {
        if (canType(pool[i], t)) {
          idx = i;
          break;
        }
      }
      if (idx === -1) {
        var fb =
          t === "syn"
            ? "c2e"
            : t === "cloze" || t === "colloc"
            ? "e2c"
            : t === "spell" || t === "listen"
            ? "c2e"
            : "e2c";
        for (i = 0; i < pool.length; i++) {
          if (canType(pool[i], fb)) {
            idx = i;
            t = fb;
            break;
          }
        }
        if (idx === -1) {
          idx = 0;
          t = "e2c";
        }
      }
      var w = pool.splice(idx, 1)[0];
      if (w && store.srs[w.id] && store.srs[w.id].lastType === t) {
        t = altReviewType(w, t);
      }
      var q = buildQuestion(w, t);
      if (q) out.push(q);
    });
    return out;
  }

  function currentRoundSize() {
    return (store.settings && store.settings.roundSize) || 20;
  }
  function pickWords(mode, size) {
    size = size || 20;
    if (mode === "review") {
      return shuffle(dueWords(size));
    }
    if (mode === "wrong") {
      var list = wrongEntries()
        .filter(function (x) {
          return !isMastered(x.word.id);
        })
        .sort(function (a, b) {
          var ad = (store.srs[a.word.id] && store.srs[a.word.id].due) || 0;
          var bd = (store.srs[b.word.id] && store.srs[b.word.id].due) || 0;
          if (ad !== bd) return ad - bd;
          return (b.info.n || 0) - (a.info.n || 0);
        })
        .map(function (x) {
          return x.word;
        })
        .slice(0, size);
      return shuffle(list);
    }
    var targets = pickTierTargets(size);
    var selected = [];
    var ids = {};
    // 到期复习词优先，最多占本轮 40%
    dueWords(Math.min(size, Math.max(1, Math.ceil(size * 0.4)))).forEach(function (w) {
      if (!ids[w.id]) {
        ids[w.id] = true;
        selected.push(w);
      }
    });
    var now = Date.now();
    var recentCut = now - 12 * 60 * 60 * 1000;
    [1, 2, 3].forEach(function (tier) {
      var have = selected.filter(function (w) {
        return w.diff === tier;
      }).length;
      var need = Math.min(Math.max(0, targets[tier] - have), size - selected.length);
      if (need <= 0) return;
      var unseen = shuffle(
        WORDS.filter(function (w) {
          return !ids[w.id] && w.diff === tier && !store.seen[w.id];
        })
      );
      var rested = shuffle(
        WORDS.filter(function (w) {
          return (
            !ids[w.id] &&
            w.diff === tier &&
            store.seen[w.id] &&
            (store.seen[w.id] || 0) <= recentCut
          );
        })
      );
      var pool = unseen.concat(rested);
      if (pool.length < need) {
        var inPool = {};
        pool.forEach(function (w) {
          inPool[w.id] = true;
        });
        pool = pool.concat(
          shuffle(
            WORDS.filter(function (w) {
              return !ids[w.id] && !inPool[w.id] && w.diff === tier;
            })
          )
        );
      }
      pool.slice(0, need).forEach(function (w) {
        if (!ids[w.id]) {
          ids[w.id] = true;
          selected.push(w);
        }
      });
    });
    if (selected.length < size) {
      var rest = shuffle(
        WORDS.filter(function (w) {
          return !ids[w.id];
        })
      );
      rest.slice(0, size - selected.length).forEach(function (w) {
        ids[w.id] = true;
        selected.push(w);
      });
    }
    return shuffle(selected).slice(0, size);
  }

  function saveProgress() {
    if (!round) {
      store.progress = null;
    } else {
      store.progress = {
        round: round,
        answered: answered,
        selectedIdx: selectedIdx,
        typedAnswer: typedAnswer,
        savedAt: Date.now(),
      };
    }
    saveStore();
  }
  function beginQuestions(mode, questions) {
    round = {
      mode: mode,
      questions: questions,
      idx: 0,
      answers: [],
      wrongIds: [],
      startTs: Date.now(),
      endTs: 0,
    };
    answered = false;
    selectedIdx = -1;
    typedAnswer = "";
    screen = "quiz";
    saveProgress();
    render();
  }
  function isExamMode() {
    return !!(store.settings && store.settings.examMode);
  }
  function beginRound(mode, words, typesOverride) {
    var includeSpell = mode === "spelling" ? true : isExamMode();
    var types = typesOverride || typePlan(words.length, includeSpell);
    var questions = assignQuestions(words, types);
    beginQuestions(mode, questions);
  }
  function resumeRound() {
    var p = store.progress;
    if (!p || !p.round || !Array.isArray(p.round.questions) || !p.round.questions.length) {
      toast("没有可继续的练习");
      return;
    }
    round = p.round;
    restoreCurrentAnswer();
    if (p.answered) {
      var q = currentQ();
      var rec = answerForQuestion(q);
      if (rec && !q.input && selectedIdx < 0 && !rec.unknown) {
        if (rec.correct) selectedIdx = q.correctIndex;
        else if (typeof p.selectedIdx === "number") selectedIdx = p.selectedIdx;
      }
      if (q && q.input && !typedAnswer && typeof p.typedAnswer === "string") {
        typedAnswer = p.typedAnswer;
      }
      if (!rec) {
        answered = true;
        selectedIdx = typeof p.selectedIdx === "number" ? p.selectedIdx : -1;
        typedAnswer = typeof p.typedAnswer === "string" ? p.typedAnswer : "";
      }
    }
    screen = "quiz";
    render();
  }
  function startRound(mode) {
    if (store.progress && !confirm("开始新一轮会覆盖上次未完成的练习，确定吗？")) return;
    var size = currentRoundSize();
    var words = pickWords(mode, size);
    if (!words.length) {
      if (mode === "wrong") toast("错词本是空的，先做一轮吧");
      else if (mode === "review") toast("今天没有到期需要复习的词");
      else toast("暂时没有可练习的词");
      return;
    }
    beginRound(mode, words);
  }
  function startSpellingRound() {
    if (store.progress && !confirm("开始新一轮会覆盖上次未完成的练习，确定吗？")) return;
    var size = currentRoundSize();
    var words = pickWords("normal", size);
    if (!words.length) {
      toast("暂时没有可练习的词");
      return;
    }
    var types = [];
    for (var i = 0; i < words.length; i++) {
      types.push(i % 2 === 0 ? "spell" : "listen");
    }
    beginRound("spelling", words, shuffle(types));
  }
  function startConfusionRound() {
    if (store.progress && !confirm("开始新一轮会覆盖上次未完成的练习，确定吗？")) return;
    var size = currentRoundSize();
    var pairs = confusionPairs().slice(0, size);
    if (!pairs.length) {
      toast("还没有易混词记录，答错选择题后会自动积累");
      return;
    }
    var cycle = ["e2c", "c2e", "syn", "cloze", "colloc"];
    var questions = [];
    pairs.forEach(function (p, i) {
      var w = BY_ID[p.targetId];
      var other = BY_ID[p.otherId];
      if (!w || !other) return;
      var t = cycle[i % cycle.length];
      if (!canType(w, t)) t = canType(w, "e2c") ? "e2c" : "c2e";
      var q = buildQuestion(w, t, other);
      if (q) questions.push(q);
    });
    if (!questions.length) {
      toast("暂时没有可练习的易混词");
      return;
    }
    beginQuestions("confuse", questions);
  }

  /* ---------------- quiz flow ---------------- */
  function currentQ() {
    return round.questions[round.idx];
  }
  function currentIsCorrect(q) {
    if (q.input) {
      for (var k = round.answers.length - 1; k >= 0; k--) {
        if (round.answers[k].wordId === q.word.id) return !!round.answers[k].correct;
      }
      return false;
    }
    return selectedIdx === q.correctIndex;
  }
  function chooseOption(i) {
    if (answered || !round) return;
    var q = currentQ();
    if (q.input) return;
    if (i !== -1 && (i < 0 || i >= q.options.length)) return;
    answered = true;
    selectedIdx = i;
    var opt = i >= 0 ? q.options[i] : null;
    var isCorrect = i === q.correctIndex;
    round.answers.push({
      type: q.type,
      wordId: q.word.id,
      diff: q.word.diff,
      correct: isCorrect,
      unknown: i === -1,
      selectedIdx: i,
      chosen: opt ? opt.text : "",
      chosenRefId: opt && opt.refId ? opt.refId : null,
    });
    if (!isCorrect) {
      round.wrongIds.push(q.word.id);
      if (opt && opt.refId && opt.refId !== q.word.id) {
        if (!store.confusions) store.confusions = {};
        if (!store.confusions[q.word.id]) store.confusions[q.word.id] = {};
        store.confusions[q.word.id][opt.refId] =
          (store.confusions[q.word.id][opt.refId] || 0) + 1;
      }
    }
    recordAnswer(q.word, isCorrect, q.type);
    saveProgress();
    renderQuiz();
  }
  function submitInput() {
    if (answered || !round) return;
    var q = currentQ();
    if (!q.input) return;
    var el = document.getElementById("answerInput");
    var val = el ? String(el.value || "").trim() : "";
    if (!val) {
      toast("先输入你的答案");
      return;
    }
    typedAnswer = val;
    answered = true;
    selectedIdx = -1;
    var isCorrect = normAnswer(val) === normAnswer(q.answer);
    round.answers.push({
      type: q.type,
      wordId: q.word.id,
      diff: q.word.diff,
      correct: isCorrect,
      unknown: false,
      selectedIdx: -1,
      input: val,
    });
    if (!isCorrect) round.wrongIds.push(q.word.id);
    recordAnswer(q.word, isCorrect, q.type);
    saveProgress();
    renderQuiz();
  }
  function answerForQuestion(q) {
    if (!round || !q) return null;
    for (var k = round.answers.length - 1; k >= 0; k--) {
      if (round.answers[k].wordId === q.word.id) return round.answers[k];
    }
    return null;
  }
  function restoreCurrentAnswer() {
    var q = currentQ();
    var rec = answerForQuestion(q);
    if (!rec) {
      answered = false;
      selectedIdx = -1;
      typedAnswer = "";
      return;
    }
    answered = true;
    if (q.input) {
      selectedIdx = -1;
      typedAnswer = rec.input || "";
      return;
    }
    typedAnswer = "";
    if (typeof rec.selectedIdx === "number") {
      selectedIdx = rec.selectedIdx;
    } else if (rec.unknown) {
      selectedIdx = -1;
    } else {
      selectedIdx = -1;
      (q.options || []).forEach(function (o, idx) {
        if (o.text === rec.chosen) selectedIdx = idx;
      });
    }
  }
  function nextQuestion() {
    if (!answered) return;
    if (round.idx < round.questions.length - 1) {
      round.idx += 1;
      restoreCurrentAnswer();
      saveProgress();
      render();
    } else {
      finishRound();
    }
  }
  function prevQuestion() {
    if (!round || round.idx <= 0 || !answered) return;
    round.idx -= 1;
    restoreCurrentAnswer();
    saveProgress();
    render();
  }
  function finishRound() {
    round.endTs = Date.now();
    var totalWeight = 0;
    var earnedWeight = 0;
    var correct = 0;
    var byType = {};
    round.answers.forEach(function (a) {
      totalWeight += a.diff;
      if (a.correct) {
        earnedWeight += a.diff;
        correct += 1;
      }
      if (!byType[a.type]) byType[a.type] = { correct: 0, total: 0 };
      byType[a.type].total += 1;
      if (a.correct) byType[a.type].correct += 1;
    });
    var scoreRate = totalWeight ? earnedWeight / totalWeight : 0;
    var band = bandFor(scoreRate);
    var timeSec = Math.max(1, Math.round((round.endTs - round.startTs) / 1000));
    lastResult = {
      ts: round.endTs,
      mode: round.mode,
      total: round.answers.length,
      correct: correct,
      scoreRate: scoreRate,
      band: band.range,
      bandRange: band.range,
      level: band.level,
      levelLabel: band.label,
      timeSec: timeSec,
      byType: byType,
      wrongIds: round.wrongIds.slice(),
    };
    store.rounds.push(lastResult);
    if (store.rounds.length > 100) store.rounds = store.rounds.slice(-100);
    round = null;
    answered = false;
    selectedIdx = -1;
    typedAnswer = "";
    store.progress = null;
    saveStore();
    screen = "result";
    render();
  }

  /* ---------------- rendering ---------------- */
  function render() {
    backBtn.hidden = screen === "home";
    topRight.innerHTML = "";
    if (screen === "home") renderHome();
    else if (screen === "quiz") renderQuiz();
    else if (screen === "result") renderResult();
    else if (screen === "wrongbook") renderWrongBook();
    else if (screen === "history") renderHistory();
    else if (screen === "topics") renderTopics();
    window.scrollTo(0, 0);
  }

  function renderHome() {
    var rounds = store.rounds;
    var last = rounds.length ? rounds[rounds.length - 1] : null;
    var todo = wrongTodoCount();
    var size = currentRoundSize();
    var targets = pickTierTargets(size);
    var due = dueCount();
    var streak = studyStreak();
    var fresh = newWordCount();
    var confusions = confusionPairs();
    var progress = store.progress;
    var recentHtml = "";
    if (rounds.length) {
      recentHtml =
        '<div class="section-title">最近成绩</div><div class="card">' +
        rounds
          .slice(-3)
          .reverse()
          .map(function (r) {
            return (
              '<div class="recent-item"><div><div>' +
              Math.round((r.scoreRate || 0) * 100) +
              '% · ' +
              r.correct +
              "/" +
              r.total +
              '</div><div class="recent-meta">' +
              fmtDate(r.ts) +
              (r.mode === "wrong"
                ? " · 错词专练"
                : r.mode === "review"
                ? " · 今日复习"
                : r.mode === "confuse"
                ? " · 易混词专项"
                : r.mode === "spelling"
                ? " · 拼写专项"
                : "") +
              "</div></div><span class=\"band-chip\">" +
              esc(roundBand(r)) +
              "</span></div>"
            );
          })
          .join("") +
        "</div>";
    }
    var roundSelector =
      '<div class="round-size-row"><span class="round-size-label">每轮题量</span><div class="seg" id="sizeSeg">' +
      ROUND_SIZES.map(function (s) {
        return (
          '<button class="seg-btn' +
          (s === size ? " active" : "") +
          '" data-size="' +
          s +
          '">' +
          s +
          " 题</button>"
        );
      }).join("") +
      "</div></div>";
    var examMode = isExamMode();
    var modeSelector =
      '<div class="round-size-row"><span class="round-size-label">练习模式</span><div class="seg" id="modeSeg">' +
      '<button class="seg-btn' +
      (!examMode ? " active" : "") +
      '" data-exam="0">休闲刷词</button>' +
      '<button class="seg-btn' +
      (examMode ? " active" : "") +
      '" data-exam="1">备考模式</button>' +
      "</div></div>";
    var resumeHtml =
      progress && progress.round
        ? '<button class="btn btn-secondary" id="resumeBtn">继续上次练习（已答 ' +
          (progress.round.answers ? progress.round.answers.length : 0) +
          " / " +
          progress.round.questions.length +
          "）</button>"
        : "";
    view.innerHTML =
      '<h1 class="home-title">雅思高频词 · 每日词汇训练</h1>' +
      '<p class="home-sub">间隔复习 + 选择题为主，休闲刷词 / 备考模式随时切换，答完即看解析与掌握度。</p>' +
      '<div class="stat-grid">' +
      '<div class="stat-card"><div class="stat-num">' +
      due +
      '</div><div class="stat-label">今日待复习</div></div>' +
      '<div class="stat-card"><div class="stat-num">' +
      fresh +
      '</div><div class="stat-label">未学新词</div></div>' +
      '<div class="stat-card"><div class="stat-num">' +
      streak +
      ' 天</div><div class="stat-label">连续学习</div></div>' +
      '<div class="stat-card"><div class="stat-num">' +
      todo +
      '</div><div class="stat-label">待巩固错词</div></div>' +
      '<div class="stat-card"><div class="stat-num">' +
      (last ? esc(roundBand(last)) : "—") +
      '</div><div class="stat-label">最近参考分</div></div>' +
      '<div class="stat-card"><div class="stat-num">' +
      rounds.length +
      '</div><div class="stat-label">已完成轮次</div></div>' +
      "</div>" +
      roundSelector +
      modeSelector +
      '<div class="btn-stack">' +
      resumeHtml +
      '<button class="btn btn-primary" id="startBtn">开始 ' + size + " 题</button>" +
      (due
        ? '<button class="btn btn-secondary" id="reviewBtn">今日复习（到期 ' + due + " 词）</button>"
        : "") +
      (todo
        ? '<button class="btn btn-secondary" id="wrongDrillBtn">只练错词（' + Math.min(todo, size) + " 词）</button>"
        : "") +
      (confusions.length
        ? '<button class="btn btn-secondary" id="confuseBtn">易混词专项（' +
          Math.min(confusions.length, size) +
          " 组）</button>"
        : "") +
      '<button class="btn btn-secondary" id="spellingBtn">拼写专项（默写 / 听写）</button>' +
      (TOPICS.length
        ? '<button class="btn btn-secondary" id="topicsBtn">话题词伙（' + TOPICS.length + " 个话题）</button>"
        : "") +
      '<div class="btn-row">' +
      '<button class="btn btn-secondary" id="wbBtn">错词本' + (todo ? "（" + todo + "）" : "") + "</button>" +
      '<button class="btn btn-secondary" id="hisBtn">历史成绩</button>' +
      "</div></div>" +
      '<div class="note">' +
      "本轮安排：" +
      esc(targets.hint) +
      "（基础 " +
      targets[1] +
      " / 进阶 " +
      targets[2] +
      " / 难词 " +
      targets[3] +
      "）。普通轮次会优先安排到期复习词和未学新词；答错选择题会自动积累易混词对。<br>休闲刷词只含选择题；备考模式加入看义拼写与听音拼写，也可随时进入「拼写专项」单独练。<br>参考分按本词库加权正确率粗略换算，仅用于追踪个人变化，不代表雅思考试成绩。" +
      "</div>" +
      '<div class="section-title">学习数据</div>' +
      '<div class="btn-row">' +
      '<button class="btn btn-secondary" id="exportBtn">导出备份</button>' +
      '<button class="btn btn-secondary" id="importBtn">导入备份</button>' +
      "</div>" +
      '<input type="file" id="importFile" accept="application/json,.json" hidden />' +
      '<div class="note" style="margin-top:8px">学习记录仅保存在本机浏览器，清缓存或换设备前建议先导出备份；新设备可通过导入恢复。</div>' +
      recentHtml;
    $("#startBtn").onclick = function () {
      startRound("normal");
    };
    var resume = $("#resumeBtn");
    if (resume) resume.onclick = resumeRound;
    var review = $("#reviewBtn");
    if (review)
      review.onclick = function () {
        startRound("review");
      };
    var drill = $("#wrongDrillBtn");
    if (drill)
      drill.onclick = function () {
        startRound("wrong");
      };
    var confuseBtn = $("#confuseBtn");
    if (confuseBtn) confuseBtn.onclick = startConfusionRound;
    var spellingBtn = $("#spellingBtn");
    if (spellingBtn) spellingBtn.onclick = startSpellingRound;
    var topicsBtn = $("#topicsBtn");
    if (topicsBtn)
      topicsBtn.onclick = function () {
        screen = "topics";
        render();
      };
    view.querySelectorAll("[data-size]").forEach(function (b) {
      b.onclick = function () {
        var s = parseInt(b.getAttribute("data-size"), 10);
        if (ROUND_SIZES.indexOf(s) === -1) return;
        store.settings.roundSize = s;
        saveStore();
        render();
      };
    });
    view.querySelectorAll("[data-exam]").forEach(function (b) {
      b.onclick = function () {
        store.settings.examMode = b.getAttribute("data-exam") === "1";
        saveStore();
        render();
      };
    });
    $("#wbBtn").onclick = function () {
      screen = "wrongbook";
      render();
    };
    $("#hisBtn").onclick = function () {
      screen = "history";
      render();
    };
    $("#exportBtn").onclick = exportBackup;
    var importBtn = $("#importBtn");
    var importFile = $("#importFile");
    importBtn.onclick = function () {
      importFile.value = "";
      importFile.click();
    };
    importFile.onchange = function () {
      if (importFile.files && importFile.files[0]) importBackupFile(importFile.files[0]);
    };
  }

  function exportBackup() {
    var payload = {
      app: "ielts-vocab-pwa",
      schema: 2,
      exportedAt: new Date().toISOString(),
      data: store,
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var d = new Date();
    var pad = function (n) {
      return (n < 10 ? "0" : "") + n;
    };
    var name =
      "ielts-vocab-backup-" +
      d.getFullYear() +
      "-" +
      pad(d.getMonth() + 1) +
      "-" +
      pad(d.getDate()) +
      ".json";
    downloadBlob(blob, name, "备份已导出");
  }
  function importBackupFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result || ""));
        var data = parsed && parsed.data ? parsed.data : parsed;
        if (
          !data ||
          typeof data !== "object" ||
          !Array.isArray(data.rounds) ||
          !data.wrongBook ||
          typeof data.wrongBook !== "object" ||
          !data.seen ||
          typeof data.seen !== "object"
        ) {
          throw new Error("invalid");
        }
        if (!confirm("导入备份将覆盖当前学习记录（历史、错词本、复习进度），确定吗？")) return;
        store = migrateLegacy(data);
        round = null;
        answered = false;
        selectedIdx = -1;
        lastResult = null;
        saveStore();
        screen = "home";
        render();
        toast("备份已导入");
      } catch (e) {
        toast("备份文件格式无效");
      }
    };
    reader.onerror = function () {
      toast("读取文件失败");
    };
    reader.readAsText(file);
  }

  function speakBtnHtml(text, accent, cls) {
    return (
      '<button class="speak-btn' +
      (cls ? " " + cls : "") +
      '" data-speak="' +
      esc(text) +
      '" data-accent="' +
      (accent || "uk") +
      '" aria-label="发音">' +
      SPEAKER_SVG +
      "</button>"
    );
  }
  function getExamples(w) {
    if (w.examples && w.examples.length) return w.examples;
    if (w.ex_en) return [{ en: w.ex_en, cn: w.ex_cn || "" }];
    return [];
  }
  function getSenses(w) {
    if (w.senses && w.senses.length) return w.senses;
    return [{ pos: w.pos || "", cn: w.cn || "", endef: w.endef || "" }];
  }
  function phoneticHtml(w) {
    var parts = [];
    if (w.uk) {
      parts.push(
        '<span class="ph-item"><span class="ph-tag">英</span> /' +
          esc(w.uk) +
          "/" +
          speakBtnHtml(w.word, "uk") +
          "</span>"
      );
    }
    if (w.us) {
      parts.push(
        '<span class="ph-item"><span class="ph-tag">美</span> /' +
          esc(w.us) +
          "/" +
          speakBtnHtml(w.word, "us") +
          "</span>"
      );
    }
    if (!parts.length) return "";
    return '<div class="entry-phonetic">' + parts.join("") + "</div>";
  }
  function exampleLineHtml(ex, label) {
    return (
      '<div class="ex-line">' +
      (label ? '<span class="detail-label">' + esc(label) + "</span>" : "") +
      '<div class="ex-en">' +
      esc(ex.en) +
      " " +
      speakBtnHtml(ex.en, "uk", "speak-sm") +
      '</div><div class="ex-cn">' +
      esc(ex.cn) +
      "</div></div>"
    );
  }
  function entryDetailHtml(w, opts) {
    opts = opts || {};
    var senses = getSenses(w);
    var examples = getExamples(w);
    var primarySense = senses[0];
    var headPos = primarySense.pos || w.pos;
    var html = "";
    html += '<div class="entry-head"><span class="entry-word">' + esc(w.word) + "</span>";
    if (headPos) html += '<span class="pill">' + esc(headPos) + "</span>";
    html += "</div>";
    html += phoneticHtml(w);
    html += '<div class="entry-cn">' + esc(primarySense.cn) + "</div>";
    if (primarySense.endef) {
      html += '<div class="entry-endef">' + esc(primarySense.endef) + "</div>";
    }
    if (w.syn && w.syn.length && !opts.hideSyn) {
      html +=
        '<div class="pill-row">' +
        w.syn
          .slice(0, 3)
          .map(function (s) {
            return '<span class="pill syn">≈ ' + esc(s) + "</span>";
          })
          .join("") +
        "</div>";
    }
    if (examples.length) {
      html +=
        '<div class="detail-line">' + exampleLineHtml(examples[0], "例句") + "</div>";
    }
    var restSenses = senses.slice(1);
    var restExamples = examples.slice(1);
    var extra = "";
    if (restSenses.length) {
      extra +=
        '<div class="senses-block"><div class="sub-label">其他义项</div>' +
        restSenses
          .map(function (s) {
            return (
              '<div class="sense-item">' +
              (s.pos ? '<span class="pill">' + esc(s.pos) + "</span>" : "") +
              '<span class="sense-cn">' +
              esc(s.cn) +
              "</span>" +
              (s.endef ? '<div class="entry-endef">' + esc(s.endef) + "</div>" : "") +
              "</div>"
            );
          })
          .join("") +
        "</div>";
    }
    if (restExamples.length) {
      extra += restExamples
        .map(function (ex, i) {
          return (
            '<div class="detail-line">' +
            exampleLineHtml(ex, "例句 " + (i + 2)) +
            "</div>"
          );
        })
        .join("");
    }
    if (w.phrase) {
      extra +=
        '<div class="detail-line"><span class="detail-label">常用搭配</span>' +
        esc(w.phrase) +
        "</div>";
    }
    if (w.family && w.family.length) {
      extra +=
        '<div class="detail-line"><span class="detail-label">词族 / 派生</span>' +
        w.family
          .map(function (f) {
            return (
              '<span class="pill family-pill">' +
              esc(f.word) +
              (f.pos ? " · " + esc(f.pos) : "") +
              (f.cn ? " " + esc(f.cn) : "") +
              "</span>"
            );
          })
          .join(" ") +
        "</div>";
    }
    if (w.mnemonic) {
      extra +=
        '<div class="detail-line"><span class="detail-label">记忆</span>' +
        esc(w.mnemonic) +
        "</div>";
    }
    if (opts.compact) {
      if (extra) {
        var bits = [];
        if (examples.length > 1) bits.push("例句 " + examples.length + " 条");
        if (senses.length > 1) bits.push("义项 " + senses.length + " 个");
        if (w.phrase) bits.push("常用搭配");
        if (w.family && w.family.length) bits.push("词族");
        if (w.mnemonic) bits.push("记忆法");
        html +=
          '<details class="more-details"><summary>展开更多：' +
          esc(bits.join(" · ")) +
          '</summary><div class="more-body">' +
          extra +
          "</div></details>";
      }
    } else if (extra) {
      html += '<div class="more-body">' + extra + "</div>";
    }
    return html;
  }

  function bindSpeak(root) {
    (root || view).querySelectorAll("[data-speak]").forEach(function (b) {
      b.onclick = function (e) {
        e.stopPropagation();
        speak(b.getAttribute("data-speak"), b.getAttribute("data-accent") || "uk");
      };
    });
  }

  function wordGloss(w) {
    if (!w) return "";
    var senses = getSenses(w);
    var s = senses[0] || {};
    var bits = [];
    if (s.pos || w.pos) bits.push(s.pos || w.pos);
    if (s.cn || w.cn) bits.push(s.cn || w.cn);
    return bits.join(" ");
  }
  function correctAnswerHtml(q) {
    if (q.input) {
      var ph = q.word.uk ? "英 /" + q.word.uk + "/" : q.word.us ? "美 /" + q.word.us + "/" : "";
      return (
        '<div class="fb-answer-box">' +
        '<div class="fb-answer-label">正确答案</div>' +
        '<div class="fb-answer-main">' +
        esc(q.word.word) +
        " " +
        speakBtnHtml(q.word.word, "uk") +
        "</div>" +
        '<div class="fb-answer-sub">' +
        esc(wordGloss(q.word) + (ph ? " · " + ph : "")) +
        "</div></div>"
      );
    }
    var opt = q.options[q.correctIndex];
    var ref = opt.refId ? BY_ID[opt.refId] : null;
    var label = "正确答案";
    var main;
    var sub;
    if (q.type === "e2c") {
      main = opt.text;
      sub = ref
        ? ref.word + (ref.pos ? " · " + ref.pos : "")
        : q.word.word + (q.word.pos ? " · " + q.word.pos : "");
    } else if (q.type === "syn") {
      label = "正确答案（近义词）";
      main = opt.text;
      var shared = sharedGloss(q.word, q.synAnswer);
      sub = "≈ " + q.word.word + (shared ? " · " + shared : "");
    } else {
      main = opt.text;
      sub = wordGloss(ref || q.word);
    }
    return (
      '<div class="fb-answer-box">' +
      '<div class="fb-answer-label">' +
      label +
      "</div>" +
      '<div class="fb-answer-main">' +
      esc(main) +
      "</div>" +
      (sub ? '<div class="fb-answer-sub">' + esc(sub) + "</div>" : "") +
      "</div>"
    );
  }
  function wrongPickHtml(q, idx) {
    var opt = q.options[idx];
    if (!opt) return "";
    var ref = opt.refId ? BY_ID[opt.refId] : null;
    var extra = "";
    if (q.type === "e2c") {
      if (ref) extra = " · " + ref.word + "（" + wordGloss(ref) + "）";
    } else if (ref) {
      extra = " · " + wordGloss(ref);
    }
    return (
      '<div class="fb-note fb-picked">你的选择：<span class="fb-picked-text">' +
      esc(opt.text) +
      "</span>" +
      esc(extra) +
      "</div>"
    );
  }
  function optionGlossHtml(q, idx) {
    var rows = [];
    q.options.forEach(function (o, i) {
      if (i === q.correctIndex) return;
      var ref = o.refId ? BY_ID[o.refId] : null;
      var meaning = "";
      if (q.type === "e2c") {
        if (ref) meaning = ref.word + (ref.pos ? " · " + ref.pos : "");
      } else if (ref) {
        meaning = wordGloss(ref);
      }
      rows.push(
        '<div class="og-row' +
          (i === idx ? " picked" : "") +
          '"><span class="og-key">' +
          LETTERS[i] +
          '</span><span class="og-text">' +
          esc(o.text) +
          "</span>" +
          (meaning ? '<span class="og-meta">' + esc(meaning) + "</span>" : "") +
          "</div>"
      );
    });
    if (!rows.length) return "";
    return (
      '<div class="option-gloss"><div class="og-title">其他选项' +
      (q.type === "e2c" ? "（对应单词）" : "释义") +
      "</div>" +
      rows.join("") +
      "</div>"
    );
  }

  function synPairHtml(q) {
    var syn = q.synAnswer;
    if (!syn) return "";
    var shared = sharedGloss(q.word, syn);
    var others = synList(q.word).filter(function (x) {
      return x.word !== syn.word;
    });
    var html =
      '<div class="syn-pair">' +
      '<div class="syn-pair-head">近义词对照<span class="syn-pair-arrow">' +
      esc(q.word.word) +
      " ≈ " +
      esc(syn.word) +
      "</span></div>" +
      '<div class="syn-card"><div class="syn-role">题干词</div>' +
      entryDetailHtml(q.word, { compact: true, hideSyn: true }) +
      "</div>" +
      (shared
        ? '<div class="syn-rel">两者都可表示「' + esc(shared) + "」</div>"
        : "") +
      '<div class="syn-card"><div class="syn-role">正确近义词</div>' +
      entryDetailHtml(syn) +
      "</div>";
    if (others.length) {
      html +=
        '<div class="syn-more"><span class="detail-label">其他近义词</span>' +
        others
          .map(function (x) {
            return (
              '<span class="pill syn syn-pill-say">≈ ' +
              esc(x.word) +
              speakBtnHtml(x.word, "uk", "speak-sm") +
              "</span>"
            );
          })
          .join("") +
        "</div>";
    }
    return html + "</div>";
  }

  function renderQuiz() {
    stopAllAudio();
    var q = currentQ();
    var n = round.questions.length;
    var num = round.idx + 1;
    var pct = Math.round(((round.idx + (answered ? 1 : 0)) / n) * 100);
    var meta = TYPE_META[q.type];
    var promptHtml = "";

    if (q.type === "e2c") {
      promptHtml =
        '<div class="word-hero"><div class="word-main">' +
        esc(q.word.word) +
        "</div>" +
        (q.word.pos ? '<div style="margin-top:6px"><span class="pill">' + esc(q.word.pos) + "</span></div>" : "") +
        phoneticHtml(q.word) +
        '</div><div class="entry-endef" style="text-align:center;margin-bottom:4px">选出最合适的中文释义</div>';
    } else if (q.type === "c2e") {
      promptHtml =
        '<div class="word-hero"><div class="word-main zh">' +
        esc(q.word.cn) +
        "</div>" +
        (q.word.pos ? '<div style="margin-top:8px"><span class="pill">' + esc(q.word.pos) + "</span></div>" : "") +
        '</div><div class="entry-endef" style="text-align:center;margin-bottom:4px">选择对应的英文单词</div>';
    } else if (q.type === "cloze") {
      var blanked = esc(q.word.blank_en).replace(/\s*______\s*/, ' <span class="blank">______</span> ');
      promptHtml =
        '<div class="qtype-tag plain" style="display:inline-block;margin-bottom:10px">根据例句和中文，选择最合适的词</div>' +
        '<div class="prompt-sentence">' +
        blanked +
        '</div><div class="prompt-cn">' +
        esc(q.word.ex_cn) +
        "</div>";
    } else if (q.type === "colloc") {
      var colloc = q.colloc || parseColloc(q.word) || { text: q.word.phrase || "", cn: q.word.cn };
      promptHtml =
        '<div class="qtype-tag plain" style="display:inline-block;margin-bottom:10px">根据搭配和中文，选择最合适的词</div>' +
        '<div class="prompt-sentence">' +
        esc(colloc.text) +
        '</div><div class="prompt-cn">' +
        esc(colloc.cn) +
        "</div>";
    } else if (q.type === "spell") {
      promptHtml =
        '<div class="word-hero"><div class="word-main zh">' +
        esc(q.word.cn) +
        "</div>" +
        (q.word.pos ? '<div style="margin-top:8px"><span class="pill">' + esc(q.word.pos) + "</span></div>" : "") +
        '</div><div class="entry-endef" style="text-align:center;margin-bottom:4px">根据中文写出英文单词</div>' +
        '<div class="spell-hint">首字母 ' +
        esc(String(q.word.word).charAt(0).toUpperCase()) +
        " · 共 " +
        String(q.word.word).length +
        " 个字母</div>";
    } else if (q.type === "listen") {
      promptHtml =
        '<div class="listen-panel">' +
        '<button class="listen-big" id="listenBigBtn" aria-label="播放发音">' +
        SPEAKER_SVG +
        "<span>点击播放发音</span></button>" +
        '<div class="listen-accents">' +
        '<button class="btn btn-secondary" data-listen="uk">英音</button>' +
        '<button class="btn btn-secondary" data-listen="us">美音</button>' +
        "</div></div>" +
        '<div class="entry-endef" style="text-align:center;margin-bottom:4px">听发音，写出完整的英文单词</div>';
    } else {
      promptHtml =
        '<div class="word-hero"><div class="word-main">' +
        esc(q.word.word) +
        "</div>" +
        (q.word.pos ? '<div style="margin-top:6px"><span class="pill">' + esc(q.word.pos) + "</span></div>" : "") +
        phoneticHtml(q.word) +
        "</div>" +
        '<div class="entry-endef" style="text-align:center;margin-bottom:4px">选出与它意思最接近的词</div>';
    }

    var isInput = !!q.input;
    var shownInput = typedAnswer;
    if (answered && !shownInput && round.answers.length) {
      var lastInputAns = round.answers[round.answers.length - 1];
      if (lastInputAns && lastInputAns.input) shownInput = lastInputAns.input;
    }
    var optionsHtml = "";
    if (!isInput) {
      optionsHtml = q.options
        .map(function (o, i) {
          var cls = "option";
          if (answered) {
            if (i === q.correctIndex) cls += " correct";
            else if (i === selectedIdx) cls += " wrong";
            else cls += " dim";
          }
          return (
            '<button class="' +
            cls +
            '" data-i="' +
            i +
            '" ' +
            (answered ? "disabled" : "") +
            '><span class="opt-key">' +
            LETTERS[i] +
            '</span><span class="opt-text">' +
            esc(o.text) +
            "</span></button>"
          );
        })
        .join("");
    }
    var inputHtml = "";
    if (isInput) {
      inputHtml =
        '<div class="answer-row"><input id="answerInput" class="answer-input" type="text" inputmode="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="输入英文单词" value="' +
        esc(shownInput) +
        '"' +
        (answered ? " disabled" : "") +
        ' /><button class="btn btn-primary answer-submit" id="submitAnswerBtn"' +
        (answered ? " disabled" : "") +
        ">确认</button></div>";
    }

    var fbHtml = "";
    var actionHtml = "";
    if (answered) {
      var isCorrect = currentIsCorrect(q);
      var isUnknown = !q.input && selectedIdx < 0;
      var summaryHtml = correctAnswerHtml(q);
      if (!isCorrect) {
        if (q.input) {
          summaryHtml +=
            '<div class="fb-note fb-picked">你的输入：<span class="fb-picked-text">' +
            esc(shownInput) +
            "</span></div>";
        } else if (!isUnknown) {
          summaryHtml += wrongPickHtml(q, selectedIdx);
        }
      }
      var detailsLabel = "";
      var detailsHtml = "";
      if (q.type === "syn") {
        detailsLabel = "详解：近义词对照" + (isCorrect ? "" : " · 其他选项释义");
        detailsHtml =
          (isCorrect ? "" : optionGlossHtml(q, selectedIdx)) + synPairHtml(q);
      } else if (q.input) {
        detailsLabel = "详解：完整词条（音标 / 例句 / 搭配 / 记忆）";
        detailsHtml = entryDetailHtml(q.word, { compact: true });
      } else {
        detailsLabel = isCorrect
          ? "详解：完整词条（音标 / 例句 / 搭配 / 记忆）"
          : "详解：其他选项释义 · 完整词条";
        detailsHtml =
          (isCorrect ? "" : optionGlossHtml(q, selectedIdx)) +
          entryDetailHtml(q.word, { compact: true });
      }
      var verdict = isCorrect
        ? q.input
          ? "✓ 拼写正确"
          : "✓ 答对了"
        : isUnknown
        ? "未掌握，看看正确答案"
        : q.input
        ? "✗ 拼写有误，看看正确答案"
        : "✗ 答错了，看看正确答案";
      fbHtml =
        '<div class="feedback" id="fb">' +
        '<div class="fb-title ' +
        (isCorrect ? "correct" : "wrong") +
        '">' +
        verdict +
        "</div>" +
        summaryHtml +
        (detailsHtml
          ? '<details class="feedback-details"><summary>' +
            esc(detailsLabel) +
            '</summary><div class="feedback-details-body">' +
            detailsHtml +
            "</div></details>"
          : "") +
        "</div>";
      actionHtml =
        '<div class="quiz-bottom-spacer" aria-hidden="true"></div>' +
        '<div class="quiz-action-bar" id="quizActionBar"><div class="quiz-action-inner">' +
        (round.idx > 0
          ? '<button class="btn btn-secondary quiz-prev-btn" id="prevBtn">上一题</button>'
          : "") +
        '<button class="btn btn-primary" id="nextBtn">' +
        (round.idx < n - 1 ? "下一题" : "查看成绩") +
        "</button></div></div>";
    }

    view.innerHTML =
      '<div class="progress-row"><span>' +
      num +
      " / " +
      n +
      '</span><div class="progress-track"><div class="progress-fill" style="width:' +
      pct +
      '%"></div></div><span class="qtype-tag">' +
      esc(meta.full) +
      "</span></div>" +
      '<div class="card question">' +
      promptHtml +
      (isInput
        ? inputHtml
        : '<div class="options">' +
          optionsHtml +
          "</div>" +
          (answered
            ? ""
            : '<button class="btn btn-ghost unknown-btn" id="unknownBtn">不认识，直接看答案</button>')) +
      fbHtml +
      "</div>" +
      actionHtml;

    bindSpeak();
    if (!isInput) {
      view.querySelectorAll(".option").forEach(function (btn) {
        btn.onclick = function () {
          chooseOption(parseInt(btn.getAttribute("data-i"), 10));
        };
      });
      var unknownBtn = $("#unknownBtn");
      if (unknownBtn)
        unknownBtn.onclick = function () {
          chooseOption(-1);
        };
    } else {
      var submitBtn = $("#submitAnswerBtn");
      if (submitBtn) submitBtn.onclick = submitInput;
      var inputEl = $("#answerInput");
      if (inputEl && !answered) {
        inputEl.onkeydown = function (e) {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            submitInput();
          }
        };
      }
    }
    view.querySelectorAll("[data-listen]").forEach(function (b) {
      b.onclick = function () {
        speak(q.word.word, b.getAttribute("data-listen"));
      };
    });
    var listenBig = $("#listenBigBtn");
    if (listenBig)
      listenBig.onclick = function () {
        speak(q.word.word, "uk");
      };
    if (!answered && q.type === "listen") {
      setTimeout(function () {
        if (round && !answered && currentQ() === q) speak(q.word.word, "uk");
      }, 260);
    }
    var nextBtn = $("#nextBtn");
    if (nextBtn) nextBtn.onclick = nextQuestion;
    var prevBtn = $("#prevBtn");
    if (prevBtn) prevBtn.onclick = prevQuestion;
    if (answered) {
      setTimeout(function () {
        var fb = document.getElementById("fb");
        if (!fb || !fb.scrollIntoView) return;
        var reduce =
          window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        try {
          fb.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
        } catch (e) {
          fb.scrollIntoView();
        }
      }, 40);
    }
  }

  function wrongCardHtml(id, index) {
    var w = BY_ID[id];
    if (!w) return "";
    return '<div class="wrong-card">' + entryDetailHtml(w) + "</div>";
  }

  function wrongListText(ids) {
    var lines = ["雅思高频词 · 本轮错词表", ""];
    ids.forEach(function (id, i) {
      var w = BY_ID[id];
      if (!w) return;
      lines.push(i + 1 + ". " + w.word + (w.uk ? " /" + w.uk + "/" : "") + " " + (w.pos || "") + " " + w.cn);
      if (w.syn && w.syn.length) lines.push("   同义替换: " + w.syn.join(", "));
      lines.push("   例句: " + w.ex_en);
      lines.push("         " + w.ex_cn);
      lines.push("");
    });
    return lines.join("\n");
  }

  function printWrongList(ids, opts) {
    opts = opts || {};
    var words = [];
    ids.forEach(function (id) {
      if (BY_ID[id]) words.push(BY_ID[id]);
    });
    if (!words.length) {
      toast("没有可导出的错词");
      return;
    }
    var area = document.getElementById("printArea");
    if (!area) {
      area = document.createElement("div");
      area.id = "printArea";
      document.body.appendChild(area);
    }
    var d = new Date();
    var pad = function (n) {
      return (n < 10 ? "0" : "") + n;
    };
    var dateStr = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    var html =
      '<div class="print-page">' +
      '<div class="print-header"><h1>雅思高频词 · 错词表</h1>' +
      '<div class="print-meta">' +
      esc(dateStr) +
      (opts.meta ? " · " + esc(opts.meta) : "") +
      " · 共 " +
      words.length +
      " 词</div></div>";
    words.forEach(function (w, i) {
      var senses = getSenses(w);
      var examples = getExamples(w);
      var p = senses[0] || {};
      var ph = [];
      if (w.uk) ph.push("英 /" + w.uk + "/");
      if (w.us) ph.push("美 /" + w.us + "/");
      html += '<article class="print-word">';
      html +=
        '<div class="print-word-head"><span class="print-check">□</span>' +
        '<span class="print-num">' +
        (i + 1) +
        '.</span><span class="print-word-en">' +
        esc(w.word) +
        "</span>";
      if (ph.length) html += '<span class="print-ph">' + esc(ph.join(" ")) + "</span>";
      if (p.pos || w.pos) {
        html += '<span class="print-pos">' + esc(p.pos || w.pos) + "</span>";
      }
      html += "</div>";
      html += '<div class="print-cn">' + esc(p.cn || w.cn) + "</div>";
      if (p.endef) html += '<div class="print-endef">' + esc(p.endef) + "</div>";
      if (senses.length > 1) {
        html +=
          '<div class="print-line"><b>其他义项：</b>' +
          esc(
            senses
              .slice(1)
              .map(function (s) {
                return (
                  (s.pos ? s.pos + " " : "") +
                  s.cn +
                  (s.endef ? "（" + s.endef + "）" : "")
                );
              })
              .join("；")
          ) +
          "</div>";
      }
      if (w.syn && w.syn.length) {
        html +=
          '<div class="print-line"><b>同义替换：</b>' + esc(w.syn.join(", ")) + "</div>";
      }
      examples.forEach(function (ex, idx) {
        html +=
          '<div class="print-ex"><div class="print-ex-en">' +
          (idx + 1) +
          ". " +
          esc(ex.en) +
          '</div><div class="print-ex-cn">' +
          esc(ex.cn) +
          "</div></div>";
      });
      if (w.phrase) {
        html += '<div class="print-line"><b>常用搭配：</b>' + esc(w.phrase) + "</div>";
      }
      if (w.family && w.family.length) {
        html +=
          '<div class="print-line"><b>词族 / 派生：</b>' +
          esc(
            w.family
              .map(function (f) {
                return f.word + (f.pos ? " (" + f.pos + ")" : "") + (f.cn ? " " + f.cn : "");
              })
              .join("；")
          ) +
          "</div>";
      }
      if (w.mnemonic) {
        html += '<div class="print-line"><b>记忆：</b>' + esc(w.mnemonic) + "</div>";
      }
      html += "</article>";
    });
    html +=
      '<div class="print-footer">参考分为基于本词库加权正确率的粗略换算，不代表雅思考试成绩 · 建议按到期时间用“今日复习”巩固</div></div>';
    area.innerHTML = html;
    document.body.classList.add("printing");
    var cleaned = false;
    var cleanup = function () {
      if (cleaned) return;
      cleaned = true;
      document.body.classList.remove("printing");
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    setTimeout(function () {
      window.print();
      setTimeout(cleanup, 4000);
    }, 80);
  }

  function isTouchDevice() {
    return (
      (navigator.maxTouchPoints || 0) > 0 &&
      window.matchMedia &&
      window.matchMedia("(pointer: coarse)").matches
    );
  }
  function fitLine(ctx, text, maxWidth) {
    var s = String(text == null ? "" : text);
    if (ctx.measureText(s).width <= maxWidth) return s;
    var lo = 0;
    var hi = s.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(s.slice(0, mid) + "…").width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return s.slice(0, lo) + "…";
  }
  function wrapLines(ctx, text, maxWidth, maxLines) {
    var s = String(text == null ? "" : text);
    var lines = [];
    var line = "";
    for (var i = 0; i < s.length; i++) {
      var t = line + s[i];
      if (ctx.measureText(t).width > maxWidth && line) {
        lines.push(line);
        line = s[i];
        if (lines.length >= maxLines) return lines;
      } else {
        line = t;
      }
    }
    if (line) lines.push(line);
    return lines.slice(0, maxLines);
  }
  function buildWrongListCanvases(ids, opts) {
    opts = opts || {};
    var words = [];
    ids.forEach(function (id) {
      if (BY_ID[id]) words.push(BY_ID[id]);
    });
    if (!words.length) return [];
    var W = 1080;
    var PAD = 64;
    var TOP = 64;
    var HEADER = 180;
    var BLOCK = 296;
    var FOOTER = 90;
    var PER_PAGE = 10;
    var sans = '-apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
    var serif = 'Georgia, "Times New Roman", serif';
    var d = new Date();
    var pad = function (n) {
      return (n < 10 ? "0" : "") + n;
    };
    var dateStr = d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
    var totalPages = Math.ceil(words.length / PER_PAGE);
    var canvases = [];
    for (var start = 0, pi = 0; start < words.length; start += PER_PAGE, pi++) {
      var pageWords = words.slice(start, start + PER_PAGE);
      var H = TOP + HEADER + pageWords.length * BLOCK + FOOTER;
      var c = document.createElement("canvas");
      c.width = W;
      c.height = H;
      var ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#0f766e";
      ctx.fillRect(PAD, TOP, 80, 8);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = "#0f766e";
      ctx.font = "600 34px " + sans;
      ctx.fillText("雅思高频词 · 错词表", PAD, TOP + 66);
      ctx.fillStyle = "#57534e";
      ctx.font = "400 23px " + sans;
      var metaLine =
        dateStr +
        (opts.meta ? " · " + opts.meta : "") +
        " · 共 " +
        words.length +
        " 词" +
        (totalPages > 1 ? " · 第 " + (pi + 1) + "/" + totalPages + " 页" : "");
      ctx.fillText(fitLine(ctx, metaLine, W - PAD * 2), PAD, TOP + 108);
      ctx.strokeStyle = "#eeedec";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(PAD, TOP + HEADER - 18);
      ctx.lineTo(W - PAD, TOP + HEADER - 18);
      ctx.stroke();
      var y = TOP + HEADER;
      var x = PAD + 54;
      pageWords.forEach(function (w, i) {
        var gi = start + i + 1;
        var senses = getSenses(w);
        var p0 = senses[0] || {};
        ctx.textAlign = "left";
        ctx.fillStyle = "#a8a29e";
        ctx.font = "400 22px " + sans;
        ctx.fillText(gi + ".", PAD, y + 46);
        ctx.fillStyle = "#1c1917";
        ctx.font = "700 38px " + serif;
        ctx.fillText(w.word, x, y + 46);
        var ww = ctx.measureText(w.word).width;
        var pos = p0.pos || w.pos;
        if (pos) {
          ctx.fillStyle = "#57534e";
          ctx.font = "400 22px " + sans;
          ctx.fillText(fitLine(ctx, pos, W - PAD - x - ww - 14), x + ww + 14, y + 44);
        }
        var ph = [];
        if (w.uk) ph.push("英 /" + w.uk + "/");
        if (w.us) ph.push("美 /" + w.us + "/");
        ctx.fillStyle = "#78716c";
        ctx.font = "400 21px " + sans;
        ctx.fillText(fitLine(ctx, ph.join("   "), W - PAD - x), x, y + 80);
        ctx.fillStyle = "#1c1917";
        ctx.font = "500 27px " + sans;
        ctx.fillText(fitLine(ctx, p0.cn || w.cn || "", W - PAD - x), x, y + 118);
        var ex = getExamples(w)[0];
        if (ex) {
          ctx.fillStyle = "#44403c";
          ctx.font = "400 24px " + serif;
          var lines = wrapLines(ctx, ex.en, W - PAD - x, 2);
          lines.forEach(function (ln, li) {
            ctx.fillText(ln, x, y + 156 + li * 29);
          });
          ctx.fillStyle = "#78716c";
          ctx.font = "400 21px " + sans;
          ctx.fillText(
            fitLine(ctx, ex.cn, W - PAD - x),
            x,
            y + 156 + Math.max(1, lines.length) * 29 + 4
          );
        }
        var metaParts = [];
        if (w.syn && w.syn.length) {
          metaParts.push("同义替换：" + w.syn.slice(0, 3).join(", "));
        }
        if (w.phrase) metaParts.push("搭配：" + w.phrase);
        if (metaParts.length) {
          ctx.fillStyle = "#78716c";
          ctx.font = "400 20px " + sans;
          ctx.fillText(fitLine(ctx, metaParts.join("  ·  "), W - PAD - x), x, y + 258);
        }
        if (i < pageWords.length - 1) {
          ctx.strokeStyle = "#eeedec";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(PAD, y + BLOCK - 8);
          ctx.lineTo(W - PAD, y + BLOCK - 8);
          ctx.stroke();
        }
        y += BLOCK;
      });
      ctx.strokeStyle = "#eeedec";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(PAD, H - FOOTER);
      ctx.lineTo(W - PAD, H - FOOTER);
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.fillStyle = "#a8a29e";
      ctx.font = "400 22px " + sans;
      ctx.fillText("参考分为基于本词库加权正确率的粗略换算，不代表雅思考试成绩", W / 2, H - 42);
      canvases.push(c);
    }
    return canvases;
  }
  function canvasToBlob(canvas) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error("toBlob failed"));
        }, "image/png");
      } else {
        reject(new Error("canvas unsupported"));
      }
    });
  }
  function downloadBlobs(blobs, baseName) {
    blobs.forEach(function (blob, i) {
      setTimeout(function () {
        var fileName = baseName + (blobs.length > 1 ? "-" + (i + 1) : "") + ".png";
        downloadBlob(
          blob,
          fileName,
          i === blobs.length - 1
            ? "已保存" + (blobs.length > 1 ? " " + blobs.length + " 张错词图片" : "错词图片")
            : ""
        );
      }, i * 350);
    });
  }
  function exportWrongListImage(ids, opts) {
    var canvases = buildWrongListCanvases(ids, opts);
    if (!canvases.length) {
      toast("没有可导出的错词");
      return;
    }
    toast("正在生成错词图片…");
    Promise.all(canvases.map(canvasToBlob))
      .then(function (blobs) {
        var d = new Date();
        var pad = function (n) {
          return (n < 10 ? "0" : "") + n;
        };
        var baseName =
          "ielts-wrong-" +
          d.getFullYear() +
          "-" +
          pad(d.getMonth() + 1) +
          "-" +
          pad(d.getDate());
        var files = [];
        try {
          files = blobs.map(function (blob, i) {
            return new File(
              [blob],
              baseName + (blobs.length > 1 ? "-" + (i + 1) : "") + ".png",
              { type: "image/png" }
            );
          });
        } catch (e) {
          files = [];
        }
        var canShare =
          isTouchDevice() &&
          files.length &&
          navigator.canShare &&
          navigator.canShare({ files: files });
        if (canShare) {
          navigator
            .share({ files: files, title: "雅思高频词错词表" })
            .then(
              function () {
                toast("错词图片已分享");
              },
              function (err) {
                if (err && err.name === "AbortError") return;
                downloadBlobs(blobs, baseName);
              }
            );
        } else {
          downloadBlobs(blobs, baseName);
        }
      })
      .catch(function () {
        toast("生成错词图片失败，可改用复制文字");
      });
  }

  function resultCopyText(r) {
    return (
      "雅思高频词 · 练习结果\n正确率 " +
      Math.round(r.scoreRate * 100) +
      "%（" +
      r.correct +
      "/" +
      r.total +
      "）\n雅思词汇参考分（非官方）：" +
      roundBand(r) +
      "\n词汇掌握度：" +
      roundLevel(r) +
      "（" +
      roundLevelLabel(r) +
      "）\n用时 " +
      fmtDuration(r.timeSec) +
      "\n错词 " +
      r.wrongIds.length +
      " 个" +
      (r.wrongIds.length ? "：" + r.wrongIds.map(function (id) {
        return BY_ID[id] ? BY_ID[id].word : "";
      }).filter(Boolean).join("、") : "") +
      "\n（参考分基于本词库加权正确率的粗略换算，仅用于追踪个人变化，不代表雅思考试成绩）"
    );
  }

  function diagnosticTip(r) {
    var worst = null;
    TYPE_ORDER.forEach(function (t) {
      var b = r.byType && r.byType[t];
      if (!b || !b.total) return;
      var rate = b.correct / b.total;
      if (!worst || rate < worst.rate) worst = { type: t, rate: rate };
    });
    if (!worst) return "";
    if (worst.rate >= 0.8) return "各题型表现比较均衡，保持每日复习节奏，重点关注到期词和错词巩固。";
    var tips = {
      e2c: "看词选义偏弱：先抓每个词的核心主释义，确保看到单词能快速反应出主要意思。",
      c2e: "看义选词偏弱：加强主动回忆，可以配合中译英拼写题一起练。",
      cloze: "例句填空偏弱：注意词性、搭配和上下文线索，背单词时连例句一起读。",
      syn: "近义辨析偏弱：重点看「详解」里的双词对照，区分近义词的使用语境。",
      colloc: "搭配运用偏弱：把单词和常用搭配一起记，而不是只背中文释义。",
      spell: "看义拼写偏弱：从「认识」过渡到「会拼写」，多练拼写题并朗读单词。",
      listen: "听音拼写偏弱：多听发音并跟读，注意音形对应和拼写细节。",
    };
    return tips[worst.type] || "";
  }

  function renderResult() {
    var r = lastResult;
    if (!r) {
      screen = "home";
      render();
      return;
    }
    var order = TYPE_ORDER;
    var bdHtml = order
      .filter(function (t) {
        return r.byType && r.byType[t];
      })
      .map(function (t) {
        var b = r.byType[t];
        var p = Math.round((b.correct / b.total) * 100);
        return (
          '<div class="bd-row"><span class="bd-name">' +
          esc(TYPE_META[t].full) +
          '</span><div class="bd-track"><div class="bd-fill" style="width:' +
          p +
          '%"></div></div><span class="bd-val">' +
          b.correct +
          "/" +
          b.total +
          "</span></div>"
        );
      })
      .join("");
    var wrongHtml = "";
    if (r.wrongIds.length) {
      wrongHtml =
        '<div class="section-title">本轮错词表（' +
        r.wrongIds.length +
        "）</div>" +
        '<div class="wrong-list">' +
        r.wrongIds.map(wrongCardHtml).join("") +
        "</div>" +
        '<div class="btn-row" style="margin-top:12px">' +
        '<button class="btn btn-secondary" id="copyWrongBtn">复制文字</button>' +
        '<button class="btn btn-primary" id="imgWrongBtn">保存错词图片</button>' +
        "</div>" +
        (isTouchDevice()
          ? ""
          : '<button class="btn btn-secondary" id="pdfWrongBtn" style="margin-top:10px">导出错词 PDF</button>');
    } else {
      wrongHtml = '<div class="empty">全对，本轮没有错词</div>';
    }
    view.innerHTML =
      '<div class="card">' +
      '<div class="result-hero">' +
      '<div class="result-eyebrow">' +
      (r.mode === "wrong"
        ? "错词专练完成"
        : r.mode === "review"
        ? "今日复习完成"
        : r.mode === "confuse"
        ? "易混词专项完成"
        : r.mode === "spelling"
        ? "拼写专项完成"
        : "本轮完成") +
      "</div>" +
      '<div class="band-big">' +
      esc(roundBand(r)) +
      "</div>" +
      '<div class="band-label">雅思词汇参考分（非官方）· 词汇掌握度：' +
      esc(roundLevel(r)) +
      "</div>" +
      '<div class="band-sub">' +
      esc(roundLevelLabel(r)) +
      "</div>" +
      '<div class="result-stats">' +
      '<div class="result-stat"><div class="num">' +
      Math.round(r.scoreRate * 100) +
      '%</div><div class="lab">加权正确率</div></div>' +
      '<div class="result-stat"><div class="num">' +
      r.correct +
      "/" +
      r.total +
      '</div><div class="lab">答对题数</div></div>' +
      '<div class="result-stat"><div class="num">' +
      fmtDuration(r.timeSec) +
      '</div><div class="lab">用时</div></div>' +
      "</div>" +
      '<div class="breakdown">' +
      bdHtml +
      "</div>" +
      (diagnosticTip(r)
        ? '<div class="result-tip"><span class="detail-label">诊断建议</span>' +
          esc(diagnosticTip(r)) +
          "</div>"
        : "") +
      "</div>" +
      '<div class="note">参考分按本词库加权正确率粗略换算，仅用于追踪个人变化，不代表雅思考试成绩。</div>' +
      "</div>" +
      '<div class="btn-stack" style="margin-top:14px">' +
      (r.wrongIds.length
        ? '<button class="btn btn-primary" id="retryWrongBtn">重练本轮错词（' + r.wrongIds.length + "）</button>"
        : "") +
      '<div class="btn-row">' +
      '<button class="btn btn-secondary" id="againBtn">再来一轮</button>' +
      '<button class="btn btn-secondary" id="shareBtn">保存成绩卡</button>' +
      "</div>" +
      '<button class="btn btn-ghost" id="homeBtn">回到首页</button>' +
      "</div>" +
      wrongHtml;

    bindSpeak();
    var cw = $("#copyWrongBtn");
    if (cw)
      cw.onclick = function () {
        copyText(wrongListText(r.wrongIds), "错词表已复制");
      };
    var iw = $("#imgWrongBtn");
    if (iw)
      iw.onclick = function () {
        exportWrongListImage(r.wrongIds, {
          meta:
            "本轮 " +
            r.correct +
            "/" +
            r.total +
            " · 参考分 " +
            roundBand(r) +
            " · 掌握度 " +
            roundLevel(r),
        });
      };
    var pw = $("#pdfWrongBtn");
    if (pw)
      pw.onclick = function () {
        printWrongList(r.wrongIds, {
          meta:
            "本轮 " +
            r.correct +
            "/" +
            r.total +
            " · 参考分 " +
            roundBand(r) +
            " · 掌握度 " +
            roundLevel(r),
        });
      };
    var rw = $("#retryWrongBtn");
    if (rw)
      rw.onclick = function () {
        var ids = r.wrongIds.filter(function (id) {
          return BY_ID[id];
        });
        var words = ids.map(function (id) {
          return BY_ID[id];
        });
        if (words.length) beginRound("wrong", words);
      };
    $("#againBtn").onclick = function () {
      startRound("normal");
    };
    $("#shareBtn").onclick = function () {
      saveShareCard(r);
    };
    $("#homeBtn").onclick = function () {
      screen = "home";
      render();
    };
  }

  function renderWrongBook() {
    var list = wrongEntries().sort(function (a, b) {
      if (!!isMastered(a.word.id) !== !!isMastered(b.word.id)) return isMastered(a.word.id) ? 1 : -1;
      return (b.info.n || 0) - (a.info.n || 0);
    });
    var todo = list.filter(function (x) {
      return !isMastered(x.word.id);
    }).length;
    var size = currentRoundSize();
    var html =
      '<h1 class="home-title" style="font-size:22px;margin-top:0">错词本</h1>' +
      '<p class="home-sub">答错自动收录；系统按 1 / 3 / 7 / 14 天间隔安排复习，连续答对且间隔拉长后自动标记“已掌握”。</p>';
    if (!list.length) {
      html += '<div class="empty">还没有错词，去做一轮试试吧。</div>';
      view.innerHTML = html;
      return;
    }
    html +=
      '<div class="btn-stack" style="margin-bottom:16px">' +
      (todo
        ? '<button class="btn btn-primary" id="wbDrill">只练待巩固错词（' + Math.min(todo, size) + " 词）</button>"
        : "") +
      '<button class="btn ' +
      (todo ? "btn-secondary" : "btn-primary") +
      '" id="wbImg">保存错词图片</button>' +
      (isTouchDevice()
        ? ""
        : '<button class="btn btn-secondary" id="wbPdf">导出错词本 PDF</button>') +
      '<button class="btn btn-ghost" id="wbClear">清空错词本</button>' +
      "</div>";
    list.forEach(function (x) {
      var w = x.word;
      var info = x.info;
      var mastered = isMastered(w.id);
      var srs = store.srs[w.id];
      var badge = mastered
        ? '<span class="wb-badge mastered">已掌握</span>'
        : '<span class="wb-badge todo">错 ' + (info.n || 1) + " 次 · 待巩固</span>";
      var nextHtml = mastered
        ? ""
        : '<div class="recent-meta" style="margin-top:4px">下次复习：' +
          esc(fmtDue(srs ? srs.due : info.nextTs)) +
          (srs && srs.level >= 0 ? " · 已连续答对 " + srs.reps + " 次" : "") +
          "</div>";
      html +=
        '<div class="wb-item"><div class="wb-top"><span class="wb-word">' +
        esc(w.word) +
        "</span>" +
        (w.pos ? '<span class="pill">' + esc(w.pos) + "</span>" : "") +
        badge +
        '</div><div class="wb-cn">' +
        esc(w.cn) +
        "</div>" +
        nextHtml +
        '<div class="detail-line"><span class="detail-label">例句</span><div class="ex-en">' +
        esc(w.ex_en) +
        '</div><div class="ex-cn">' +
        esc(w.ex_cn) +
        '</div></div><div style="margin-top:8px;display:flex;gap:8px;align-items:center">' +
        '<button class="speak-btn" data-speak="' +
        esc(w.word) +
        '" aria-label="发音">' + SPEAKER_SVG + '</button>' +
        '<button class="btn btn-ghost" style="width:auto;min-height:30px;padding:4px 8px" data-remove="' +
        w.id +
        '">移除</button></div></div>';
    });
    view.innerHTML = html;
    bindSpeak();
    var drill = $("#wbDrill");
    if (drill) drill.onclick = function () {
      startRound("wrong");
    };
    var wbIds = list.map(function (x) {
      return x.word.id;
    });
    var wbImg = $("#wbImg");
    if (wbImg)
      wbImg.onclick = function () {
        exportWrongListImage(wbIds, { meta: "错词本 · 待巩固 " + todo + " 词" });
      };
    var wbPdf = $("#wbPdf");
    if (wbPdf)
      wbPdf.onclick = function () {
        printWrongList(wbIds, { meta: "错词本 · 待巩固 " + todo + " 词" });
      };
    $("#wbClear").onclick = function () {
      if (!confirm("确定清空错词本吗？历史成绩不受影响。")) return;
      Object.keys(store.wrongBook).forEach(function (id) {
        delete store.srs[id];
      });
      store.wrongBook = {};
      saveStore();
      render();
      toast("错词本已清空");
    };
    view.querySelectorAll("[data-remove]").forEach(function (b) {
      b.onclick = function () {
        var id = b.getAttribute("data-remove");
        delete store.wrongBook[id];
        delete store.srs[id];
        saveStore();
        render();
      };
    });
  }

  function renderTopics() {
    var html =
      '<h1 class="home-title" style="font-size:22px;margin-top:0">话题词伙</h1>' +
      '<p class="home-sub">按雅思写作 / 口语常见话题整理的高频搭配，点击喇叭可跟读，也可复制整组用于背诵。</p>';
    TOPICS.forEach(function (t, idx) {
      html +=
        '<div class="card topic-card"><div class="topic-head"><div><div class="topic-title">' +
        esc(t.title) +
        '</div><div class="topic-en">' +
        esc(t.en) +
        '</div></div><button class="btn btn-ghost topic-copy" data-copy-topic="' +
        idx +
        '">复制本话题</button></div>';
      t.items.forEach(function (it) {
        html +=
          '<div class="topic-item"><div class="topic-en-line">' +
          esc(it.en) +
          " " +
          speakBtnHtml(it.en, "uk", "speak-sm") +
          '</div><div class="topic-cn">' +
          esc(it.cn) +
          "</div></div>";
      });
      html += "</div>";
    });
    view.innerHTML = html;
    bindSpeak();
    view.querySelectorAll("[data-copy-topic]").forEach(function (b) {
      b.onclick = function () {
        var t = TOPICS[parseInt(b.getAttribute("data-copy-topic"), 10)];
        if (!t) return;
        var lines = [t.title + " · " + t.en, ""];
        t.items.forEach(function (it) {
          lines.push(it.en + " — " + it.cn);
        });
        copyText(lines.join("\n"), "本话题词伙已复制");
      };
    });
  }

  function renderHistory() {
    var rounds = store.rounds.slice().reverse();
    var html =
      '<h1 class="home-title" style="font-size:22px;margin-top:0">历史成绩</h1>' +
      '<p class="home-sub">最近 ' + rounds.length + " 轮的加权正确率、词汇参考分（非官方）与掌握度。</p>";
    if (!rounds.length) {
      html += '<div class="empty">还没有记录。</div>';
      view.innerHTML = html;
      return;
    }
    var chartData = store.rounds.slice(-12);
    var W = 320;
    var H = 90;
    var pts = chartData.map(function (r, i) {
      var x = chartData.length === 1 ? W / 2 : (i / (chartData.length - 1)) * (W - 20) + 10;
      var y = H - 10 - (r.scoreRate || 0) * (H - 20);
      return { x: x, y: y, r: r };
    });
    var poly = pts.map(function (p) { return p.x.toFixed(1) + "," + p.y.toFixed(1); }).join(" ");
    var dots = pts.map(function (p) {
      return '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="3.2" fill="#0f766e"></circle>';
    }).join("");
    html +=
      '<div class="card" style="margin-bottom:14px"><svg viewBox="0 0 ' + W + " " + H + '" width="100%" height="' + H + '" role="img" aria-label="正确率趋势">' +
      '<line x1="10" y1="' + (H - 10) + '" x2="' + (W - 10) + '" y2="' + (H - 10) + '" stroke="#e7e5e4" stroke-width="1"/>' +
      '<polyline fill="none" stroke="#0f766e" stroke-width="2" points="' + poly + '"/>' + dots +
      "</svg></div>";
    html += rounds.map(function (r) {
      return (
        '<div class="wb-item"><div class="wb-top"><span class="wb-word" style="font-family:inherit;font-size:17px">' +
        Math.round((r.scoreRate || 0) * 100) +
        "% · " +
        r.correct +
        "/" +
        r.total +
        "</span>" +
        (r.mode === "wrong"
          ? '<span class="pill">错词专练</span>'
          : r.mode === "review"
          ? '<span class="pill">今日复习</span>'
          : r.mode === "confuse"
          ? '<span class="pill">易混词专项</span>'
          : r.mode === "spelling"
          ? '<span class="pill">拼写专项</span>'
          : "") +
        '<span class="band-chip" style="margin-left:auto">' +
        esc(roundBand(r)) +
        "</span></div>" +
        '<div class="recent-meta">' +
        fmtDate(r.ts) +
        " · 掌握度 " +
        esc(roundLevel(r)) +
        " · 用时 " +
        fmtDuration(r.timeSec) +
        " · 错词 " +
        (r.wrongIds ? r.wrongIds.length : 0) +
        " 个</div></div>"
      );
    }).join("");
    html += '<button class="btn btn-ghost" id="hisClear" style="margin-top:8px">清空历史成绩</button>';
    view.innerHTML = html;
    $("#hisClear").onclick = function () {
      if (!confirm("确定清空历史成绩吗？")) return;
      store.rounds = [];
      saveStore();
      render();
    };
  }

  /* ---------------- share card ---------------- */
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    var line = "";
    var lines = 0;
    for (var i = 0; i < text.length; i++) {
      var test = line + text[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, y);
        line = text[i];
        y += lineHeight;
        lines++;
        if (maxLines && lines >= maxLines) return y;
      } else {
        line = test;
      }
    }
    if (line) {
      ctx.fillText(line, x, y);
      y += lineHeight;
    }
    return y;
  }
  function buildShareCanvas(r) {
    var W = 1080;
    var H = 1440;
    var c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    var ctx = c.getContext("2d");
    var sans = '-apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = "#f7f7f5";
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#ffffff";
    roundRect(ctx, 56, 56, W - 112, H - 112, 44);
    ctx.fill();
    ctx.strokeStyle = "#e7e5e4";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = "#0f766e";
    roundRect(ctx, W / 2 - 44, 132, 88, 8, 4);
    ctx.fill();
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#0f766e";
    ctx.font = "600 34px " + sans;
    ctx.fillText("雅思高频词 · 词汇训练", W / 2, 214);
    ctx.fillStyle = "#a8a29e";
    ctx.font = "400 26px " + sans;
    ctx.fillText(fmtDate(r.ts), W / 2, 262);

    ctx.strokeStyle = "#eeedec";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(150, 318);
    ctx.lineTo(W - 150, 318);
    ctx.stroke();

    ctx.fillStyle = "#78716c";
    ctx.font = "400 30px " + sans;
    ctx.fillText("雅思词汇参考分（非官方）", W / 2, 410);
    ctx.fillStyle = "#0f766e";
    ctx.font = "750 140px " + sans;
    ctx.fillText(roundBand(r), W / 2, 590);
    ctx.fillStyle = "#57534e";
    ctx.font = "400 32px " + sans;
    ctx.fillText("词汇掌握度：" + roundLevel(r), W / 2, 656);
    ctx.font = "400 26px " + sans;
    ctx.fillText(roundLevelLabel(r), W / 2, 700);

    var stats = [
      { v: Math.round(r.scoreRate * 100) + "%", l: "加权正确率" },
      { v: r.correct + "/" + r.total, l: "答对题数" },
      { v: fmtDuration(r.timeSec), l: "用时" },
    ];
    var sw = 264;
    var sh = 168;
    var gap = 30;
    var startX = (W - (sw * 3 + gap * 2)) / 2;
    stats.forEach(function (s, i) {
      var x = startX + i * (sw + gap);
      ctx.fillStyle = "#fafaf9";
      roundRect(ctx, x, 736, sw, sh, 24);
      ctx.fill();
      ctx.strokeStyle = "#e7e5e4";
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = "#1c1917";
      ctx.font = "650 58px " + sans;
      ctx.fillText(s.v, x + sw / 2, 818);
      ctx.fillStyle = "#78716c";
      ctx.font = "400 26px " + sans;
      ctx.fillText(s.l, x + sw / 2, 864);
    });

    var rows = TYPE_ORDER.filter(function (t) {
      return r.byType && r.byType[t];
    });
    if (rows.length) {
      var top = 950;
      var gap = Math.min(62, Math.floor((H - 236 - top) / rows.length));
      rows.forEach(function (t, idx) {
        var b = r.byType[t];
        var rate = b.total ? b.correct / b.total : 0;
        var y = top + idx * gap;
        var labelSize = gap < 46 ? 23 : 28;
        var mid = Math.round(gap * 0.55);
        ctx.textAlign = "left";
        ctx.fillStyle = "#57534e";
        ctx.font = "400 " + labelSize + "px " + sans;
        ctx.fillText(TYPE_META[t].full, 150, y + mid);
        var barH = gap < 46 ? 10 : 13;
        var barY = y + mid - barH - 3;
        ctx.fillStyle = "#eeedec";
        roundRect(ctx, 390, barY, 400, barH, 7);
        ctx.fill();
        if (rate > 0) {
          ctx.fillStyle = "#0f766e";
          roundRect(ctx, 390, barY, Math.max(14, 400 * rate), barH, 7);
          ctx.fill();
        }
        ctx.fillStyle = "#78716c";
        ctx.font = "400 " + (gap < 46 ? 22 : 26) + "px " + sans;
        ctx.textAlign = "right";
        ctx.fillText(b.correct + "/" + b.total, W - 150, y + mid);
      });
    }

    ctx.textAlign = "center";
    ctx.strokeStyle = "#eeedec";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(150, H - 204);
    ctx.lineTo(W - 150, H - 204);
    ctx.stroke();
    ctx.fillStyle = "#a8a29e";
    ctx.font = "400 25px " + sans;
    ctx.fillText("参考分按本词库加权正确率粗略换算", W / 2, H - 150);
    ctx.fillText("仅用于追踪变化，不代表雅思考试成绩", W / 2, H - 110);
    return c;
  }
  var shareBusy = false;
  function releaseShare(delay) {
    setTimeout(function () {
      shareBusy = false;
    }, delay || 0);
  }
  function saveShareCard(r) {
    if (shareBusy) return;
    shareBusy = true;
    try {
      var canvas = buildShareCanvas(r);
      var fileName = "ielts-vocab-" + new Date().toISOString().slice(0, 10) + ".png";
      canvas.toBlob(function (blob) {
        if (!blob) {
          releaseShare(0);
          toast("生成图片失败");
          return;
        }
        var file = null;
        try {
          file = new File([blob], fileName, { type: "image/png" });
        } catch (e) {}
        var isTouch =
          (navigator.maxTouchPoints || 0) > 0 &&
          window.matchMedia &&
          window.matchMedia("(pointer: coarse)").matches;
        var canShareFiles =
          isTouch && file && navigator.canShare && navigator.canShare({ files: [file] });
        if (canShareFiles) {
          navigator
            .share({ files: [file], title: "雅思高频词成绩单" })
            .then(function () {
              releaseShare(400);
            })
            .catch(function (err) {
              if (err && err.name === "AbortError") {
                releaseShare(0);
                return;
              }
              releaseShare(400);
              downloadBlob(blob, fileName, "成绩卡已保存");
            });
        } else {
          releaseShare(900);
          downloadBlob(blob, fileName, "成绩卡已保存");
        }
      }, "image/png");
    } catch (e) {
      releaseShare(0);
      toast("生成图片失败");
    }
  }
  function downloadBlob(blob, fileName, okMsg) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 4000);
    if (okMsg) toast(okMsg);
  }

  /* ---------------- global events ---------------- */
  backBtn.onclick = function () {
    if (screen === "quiz") {
      if (!round) {
        screen = "home";
        render();
        return;
      }
      if (!round.answers.length) {
        round = null;
        answered = false;
        selectedIdx = -1;
        store.progress = null;
        saveStore();
        screen = "home";
        render();
        return;
      }
      if (confirm("退出本轮？当前进度会保留，可在首页继续。")) {
        saveProgress();
        round = null;
        answered = false;
        selectedIdx = -1;
        screen = "home";
        render();
        toast("进度已保存");
      }
      return;
    }
    screen = "home";
    render();
  };

  document.addEventListener("keydown", function (e) {
    if (screen !== "quiz") return;
    if (!answered) {
      var q = currentQ();
      if (q && q.input) {
        if (e.key === "Enter") {
          e.preventDefault();
          submitInput();
        }
        return;
      }
      var key = e.key.toLowerCase();
      var map = { "1": 0, "2": 1, "3": 2, "4": 3, a: 0, b: 1, c: 2, d: 3 };
      if (key in map) {
        e.preventDefault();
        chooseOption(map[key]);
      } else if (key === "0") {
        e.preventDefault();
        chooseOption(-1);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      nextQuestion();
    }
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }

  render();
})();
