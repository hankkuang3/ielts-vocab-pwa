(function () {
  "use strict";

  var WORDS = window.WORDS || [];
  var BY_ID = {};
  WORDS.forEach(function (w) {
    BY_ID[w.id] = w;
  });

  var STORE_KEY = "ielts_vocab_v2";
  var LEGACY_STORE_KEY = "ielts_vocab_v1";
  var DAY = 24 * 60 * 60 * 1000;
  var SRS_INTERVALS = [1, 3, 7, 14, 30]; // 天
  var MASTER_LEVEL = 3; // 间隔达到 14 天视为已掌握
  var ROUND_SIZES = [10, 20, 40];
  var TYPE_META = {
    e2c: { name: "英 → 中", full: "看词选义", ratio: 0.4 },
    c2e: { name: "中 → 英", full: "看义选词", ratio: 0.25 },
    cloze: { name: "例句填空", full: "语境运用", ratio: 0.2 },
    syn: { name: "同义替换", full: "近义辨析", ratio: 0.15 },
  };
  var TYPE_ORDER = ["e2c", "c2e", "cloze", "syn"];
  var LETTERS = ["A", "B", "C", "D"];
  var SPEAKER_SVG =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg>';

  var store = loadStore();
  var screen = "home";
  var round = null;
  var answered = false;
  var selectedIdx = -1;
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
  function speak(text, accent) {
    if (!("speechSynthesis" in window)) {
      toast("当前浏览器不支持朗读");
      return;
    }
    try {
      window.speechSynthesis.cancel();
      var isUS = accent === "us";
      var u = new SpeechSynthesisUtterance(text);
      u.lang = isUS ? "en-US" : "en-GB";
      var voices = getVoices();
      var voice = pickVoice(accent);
      if (voice) {
        u.voice = voice;
      } else if (voices.length) {
        var key = isUS ? "us" : "uk";
        if (!VOICE_WARNED[key]) {
          VOICE_WARNED[key] = true;
          toast((isUS ? "美音" : "英音") + "语音包缺失，已使用系统默认发音");
        }
      }
      u.rate = 0.95;
      window.speechSynthesis.speak(u);
    } catch (e) {}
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
      progress: null,
      settings: { roundSize: 20 },
    };
  }
  function normalizeStore(d) {
    d = d && typeof d === "object" ? d : {};
    var out = defaultStore();
    out.rounds = Array.isArray(d.rounds) ? d.rounds : [];
    out.wrongBook = d.wrongBook && typeof d.wrongBook === "object" ? d.wrongBook : {};
    out.seen = d.seen && typeof d.seen === "object" ? d.seen : {};
    out.srs = d.srs && typeof d.srs === "object" ? d.srs : {};
    out.progress =
      d.progress &&
      typeof d.progress === "object" &&
      d.progress.round &&
      Array.isArray(d.progress.round.questions) &&
      d.progress.round.questions.length
        ? d.progress
        : null;
    var rs = d.settings && +d.settings.roundSize;
    out.settings = { roundSize: ROUND_SIZES.indexOf(rs) !== -1 ? rs : 20 };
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
  function recordAnswer(word, isCorrect) {
    var now = Date.now();
    store.seen[word.id] = now;
    var rec = store.srs[word.id];
    if (!rec) rec = { level: -1, due: 0, last: 0, lapses: 0, reps: 0 };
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

  /* ---------------- mastery & difficulty ---------------- */
  function bandFor(rate) {
    if (rate >= 0.95) return { level: "优秀", label: "词汇掌握很扎实，继续保持" };
    if (rate >= 0.85) return { level: "良好", label: "高频词掌握良好，保持住" };
    if (rate >= 0.75) return { level: "中等偏上", label: "核心词基本过关，继续补盲区" };
    if (rate >= 0.6) return { level: "中等", label: "基础不错，难词还需巩固" };
    if (rate >= 0.45) return { level: "待提升", label: "常见词还需多复习巩固" };
    return { level: "需巩固", label: "高频词还需系统过一轮" };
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
  function typePlan(n) {
    var plan = [];
    TYPE_ORDER.forEach(function (t) {
      plan.push(Math.round(n * TYPE_META[t].ratio));
    });
    while (plan.reduce(function (s, x) {
      return s + x;
    }, 0) < n) {
      plan[0] += 1;
    }
    while (plan.reduce(function (s, x) {
      return s + x;
    }, 0) > n) {
      for (var i = plan.length - 1; i >= 0; i--) {
        if (plan[i] > 0) {
          plan[i] -= 1;
          break;
        }
      }
    }
    var out = [];
    plan.forEach(function (cnt, i) {
      for (var k = 0; k < cnt; k++) out.push(TYPE_ORDER[i]);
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

  function buildQuestion(w, type) {
    var options = [];
    var correctText = "";
    var chosenSyn = null;
    if (type === "syn" && !synList(w).length) {
      return buildQuestion(w, "c2e");
    }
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
      // c2e & cloze: options are English head words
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
    options = shuffle(options);
    var correctIndex = 0;
    options.forEach(function (o, i) {
      if (o.correct) correctIndex = i;
    });
    var q = { word: w, type: type, options: options, correctIndex: correctIndex };
    if (type === "syn") q.synAnswer = chosenSyn;
    return q;
  }

  function assignQuestions(words, types) {
    var synIdx = [];
    types.forEach(function (t, i) {
      if (t === "syn") synIdx.push(i);
    });
    var withSyn = shuffle(
      words.filter(function (w) {
        return synList(w).length > 0;
      })
    );
    var withoutSyn = shuffle(
      words.filter(function (w) {
        return !synList(w).length;
      })
    );
    var assigned = new Array(words.length);
    synIdx.forEach(function (i) {
      if (withSyn.length) assigned[i] = withSyn.shift();
    });
    var rest = shuffle(withSyn.concat(withoutSyn));
    var k = 0;
    for (var i = 0; i < words.length; i++) {
      if (!assigned[i]) assigned[i] = rest[k++];
    }
    return assigned
      .map(function (w, j) {
        var t = types[j];
        if (t === "syn" && !synList(w).length) t = "c2e";
        if (t === "cloze" && (!w.blank_en || w.blank_en.indexOf("______") === -1)) t = "e2c";
        return buildQuestion(w, t);
      })
      .filter(Boolean);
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
        savedAt: Date.now(),
      };
    }
    saveStore();
  }
  function beginRound(mode, words) {
    var types = typePlan(words.length);
    var questions = assignQuestions(words, types);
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
    screen = "quiz";
    saveProgress();
    render();
  }
  function resumeRound() {
    var p = store.progress;
    if (!p || !p.round || !Array.isArray(p.round.questions) || !p.round.questions.length) {
      toast("没有可继续的练习");
      return;
    }
    round = p.round;
    answered = !!p.answered;
    selectedIdx = typeof p.selectedIdx === "number" ? p.selectedIdx : -1;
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

  /* ---------------- quiz flow ---------------- */
  function currentQ() {
    return round.questions[round.idx];
  }
  function chooseOption(i) {
    if (answered || !round) return;
    var q = currentQ();
    if (i !== -1 && (i < 0 || i >= q.options.length)) return;
    answered = true;
    selectedIdx = i;
    var isCorrect = i === q.correctIndex;
    round.answers.push({
      type: q.type,
      wordId: q.word.id,
      diff: q.word.diff,
      correct: isCorrect,
      unknown: i === -1,
    });
    if (!isCorrect) round.wrongIds.push(q.word.id);
    recordAnswer(q.word, isCorrect);
    saveProgress();
    renderQuiz();
  }
  function nextQuestion() {
    if (!answered) return;
    if (round.idx < round.questions.length - 1) {
      round.idx += 1;
      answered = false;
      selectedIdx = -1;
      saveProgress();
      render();
    } else {
      finishRound();
    }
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
              (r.mode === "wrong" ? " · 错词专练" : r.mode === "review" ? " · 今日复习" : "") +
              "</div></div><span class=\"band-chip\">" +
              esc(roundLevel(r)) +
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
      '<p class="home-sub">间隔复习 + 4 种题型混合练习，答完即看解析与掌握度。</p>' +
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
      (last ? esc(roundLevel(last)) : "—") +
      '</div><div class="stat-label">最近掌握度</div></div>' +
      '<div class="stat-card"><div class="stat-num">' +
      rounds.length +
      '</div><div class="stat-label">已完成轮次</div></div>' +
      "</div>" +
      roundSelector +
      '<div class="btn-stack">' +
      resumeHtml +
      '<button class="btn btn-primary" id="startBtn">开始 ' + size + " 题</button>" +
      (due
        ? '<button class="btn btn-secondary" id="reviewBtn">今日复习（到期 ' + due + " 词）</button>"
        : "") +
      (todo
        ? '<button class="btn btn-secondary" id="wrongDrillBtn">只练错词（' + Math.min(todo, size) + " 词）</button>"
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
      "）。普通轮次会优先安排到期复习词和未学新词。<br>掌握度按题目难度加权计算，仅反映本词库内的词汇识别水平，不代表雅思考试成绩。" +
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
    view.querySelectorAll(".seg-btn").forEach(function (b) {
      b.onclick = function () {
        var s = parseInt(b.getAttribute("data-size"), 10);
        if (ROUND_SIZES.indexOf(s) === -1) return;
        store.settings.roundSize = s;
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

    var optionsHtml = q.options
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

    var fbHtml = "";
    var actionHtml = "";
    if (answered) {
      var isCorrect = selectedIdx === q.correctIndex;
      var isUnknown = selectedIdx < 0;
      var summaryHtml =
        correctAnswerHtml(q) +
        (isCorrect || isUnknown ? "" : wrongPickHtml(q, selectedIdx));
      var detailsLabel = "";
      var detailsHtml = "";
      if (q.type === "syn") {
        detailsLabel = "详解：近义词对照" + (isCorrect ? "" : " · 其他选项释义");
        detailsHtml =
          (isCorrect ? "" : optionGlossHtml(q, selectedIdx)) + synPairHtml(q);
      } else {
        detailsLabel = isCorrect
          ? "详解：完整词条（音标 / 例句 / 搭配 / 记忆）"
          : "详解：其他选项释义 · 完整词条";
        detailsHtml =
          (isCorrect ? "" : optionGlossHtml(q, selectedIdx)) +
          entryDetailHtml(q.word, { compact: true });
      }
      fbHtml =
        '<div class="feedback" id="fb">' +
        '<div class="fb-title ' +
        (isCorrect ? "correct" : "wrong") +
        '">' +
        (isCorrect ? "✓ 答对了" : isUnknown ? "未掌握，看看正确答案" : "✗ 答错了，看看正确答案") +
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
      '<div class="options">' +
      optionsHtml +
      "</div>" +
      (answered
        ? ""
        : '<button class="btn btn-ghost unknown-btn" id="unknownBtn">不认识，直接看答案</button>') +
      fbHtml +
      "</div>" +
      actionHtml;

    bindSpeak();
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
    var nextBtn = $("#nextBtn");
    if (nextBtn) nextBtn.onclick = nextQuestion;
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
      if (w.mnemonic) {
        html += '<div class="print-line"><b>记忆：</b>' + esc(w.mnemonic) + "</div>";
      }
      html += "</article>";
    });
    html +=
      '<div class="print-footer">掌握度按题目难度加权，仅反映词汇识别水平，不代表雅思考试成绩 · 建议按到期时间用“今日复习”巩固</div></div>';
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

  function resultCopyText(r) {
    return (
      "雅思高频词 · 练习结果\n正确率 " +
      Math.round(r.scoreRate * 100) +
      "%（" +
      r.correct +
      "/" +
      r.total +
      "）\n词汇掌握度：" +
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
      "\n（掌握度仅反映本词库内的词汇识别水平，不代表雅思考试成绩）"
    );
  }

  function renderResult() {
    var r = lastResult;
    if (!r) {
      screen = "home";
      render();
      return;
    }
    var order = ["e2c", "c2e", "cloze", "syn"];
    var bdHtml = order
      .filter(function (t) {
        return r.byType[t];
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
        '<button class="btn btn-primary" id="pdfWrongBtn">导出 PDF</button>' +
        "</div>";
    } else {
      wrongHtml = '<div class="empty">全对，本轮没有错词</div>';
    }
    view.innerHTML =
      '<div class="card">' +
      '<div class="result-hero">' +
      '<div class="result-eyebrow">' +
      (r.mode === "wrong" ? "错词专练完成" : r.mode === "review" ? "今日复习完成" : "本轮完成") +
      "</div>" +
      '<div class="band-big">' +
      esc(roundLevel(r)) +
      "</div>" +
      '<div class="band-label">词汇掌握度 · ' +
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
      "</div></div>" +
      '<div class="note">加权正确率按题目难度计算；掌握度仅反映本词库内的词汇识别水平，不代表雅思考试成绩。</div>' +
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
    var pw = $("#pdfWrongBtn");
    if (pw)
      pw.onclick = function () {
        printWrongList(r.wrongIds, {
          meta: "本轮 " + r.correct + "/" + r.total + " · 掌握度 " + roundLevel(r),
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
      '<button class="btn btn-secondary" id="wbPdf">导出错词本 PDF</button>' +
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
    var wbPdf = $("#wbPdf");
    if (wbPdf)
      wbPdf.onclick = function () {
        printWrongList(
          list.map(function (x) {
            return x.word.id;
          }),
          { meta: "错词本 · 待巩固 " + todo + " 词" }
        );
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

  function renderHistory() {
    var rounds = store.rounds.slice().reverse();
    var html =
      '<h1 class="home-title" style="font-size:22px;margin-top:0">历史成绩</h1>' +
      '<p class="home-sub">最近 ' + rounds.length + " 轮的加权正确率与词汇掌握度（不代表雅思考试成绩）。</p>";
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
          : "") +
        '<span class="band-chip" style="margin-left:auto">' +
        esc(roundLevel(r)) +
        "</span></div>" +
        '<div class="recent-meta">' +
        fmtDate(r.ts) +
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
    ctx.fillText("词汇掌握度", W / 2, 410);
    ctx.fillStyle = "#0f766e";
    ctx.font = "750 190px " + sans;
    ctx.fillText(roundLevel(r), W / 2, 606);
    ctx.fillStyle = "#57534e";
    ctx.font = "400 34px " + sans;
    ctx.fillText(roundLevelLabel(r), W / 2, 670);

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

    var order = ["e2c", "c2e", "cloze", "syn"];
    var rows = order.filter(function (t) {
      return r.byType && r.byType[t];
    });
    if (rows.length) {
      var top = 974;
      rows.forEach(function (t, idx) {
        var b = r.byType[t];
        var rate = b.total ? b.correct / b.total : 0;
        var y = top + idx * 62;
        ctx.textAlign = "left";
        ctx.fillStyle = "#57534e";
        ctx.font = "400 28px " + sans;
        ctx.fillText(TYPE_META[t].full, 150, y + 30);
        ctx.fillStyle = "#eeedec";
        roundRect(ctx, 390, y + 16, 400, 13, 7);
        ctx.fill();
        if (rate > 0) {
          ctx.fillStyle = "#0f766e";
          roundRect(ctx, 390, y + 16, Math.max(14, 400 * rate), 13, 7);
          ctx.fill();
        }
        ctx.fillStyle = "#78716c";
        ctx.font = "400 26px " + sans;
        ctx.textAlign = "right";
        ctx.fillText(b.correct + "/" + b.total, W - 150, y + 30);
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
    ctx.fillText("掌握度按题目难度加权，仅反映词汇识别水平", W / 2, H - 150);
    ctx.fillText("不代表雅思考试成绩", W / 2, H - 110);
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
    toast(okMsg || "已保存");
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
