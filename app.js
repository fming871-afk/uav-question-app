"use strict";

const QUESTION_URL = "./data/questions.json";
const QUESTION_URL_FALLBACKS = ["./data/questions.json"];
const QUESTION_LOAD_HELP = "题库加载失败，请通过部署后的 HTTPS 公网链接打开，或本地用静态 HTTP 服务打开，并确认 ./data/questions.json 存在。";
const STORE_KEY = "uav_remote_sensing_practice_v1";
const PROFILE_KEY = "uav_remote_sensing_profiles_v1";
const DEFAULT_PROFILE_ID = "default";
const STORE_VERSION = 2;
const EXAM_SIZE = 80;

let questions = [];
let questionMap = new Map();
let profileState = loadProfiles();
let userStore = loadStore();
let questionLoadError = "";
let practiceSession = null;
let examSession = null;
let lastExamResult = null;
let progressFilter = "all";

const app = document.getElementById("app");

document.addEventListener("DOMContentLoaded", init);
window.addEventListener("hashchange", render);
document.addEventListener("click", handleClick);
document.addEventListener("change", handleChange);
document.addEventListener("submit", handleSubmit);

async function init() {
  registerServiceWorker();
  await loadQuestions();
  render();
}

async function loadQuestions(forceNetwork = false) {
  questionLoadError = "";
  if (location.protocol === "file:") {
    questions = [];
    questionMap = new Map();
    questionLoadError = `${QUESTION_LOAD_HELP} 当前打开方式是 file://，浏览器通常会拦截题库 JSON 加载。`;
    return;
  }

  const errors = [];
  for (const url of QUESTION_URL_FALLBACKS) {
    try {
      const response = await fetch(url, { cache: forceNetwork ? "reload" : "default" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      questions = Array.isArray(data) ? data : [];
      questionMap = new Map(questions.map((question) => [question.id, question]));
      warmImageCache();
      return;
    } catch (error) {
      errors.push(`${url}: ${error.message}`);
    }
  }

  questions = [];
  questionMap = new Map();
  questionLoadError = `${QUESTION_LOAD_HELP} 详细错误：${errors.join("；")}`;
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./service-worker.js").catch(() => {});
  });
}

async function warmImageCache() {
  if (!("caches" in window) || !questions.length) return;
  const imagePaths = [...new Set(questions.flatMap((question) => question.images || []))];
  if (!imagePaths.length) return;
  try {
    const cache = await caches.open("uav-question-assets-v1");
    await cache.addAll(imagePaths);
  } catch (error) {
    console.warn("部分图片未能预缓存", error);
  }
}

function defaultStore() {
  return {
    version: STORE_VERSION,
    records: {},
    mistakes: {},
    exams: [],
    daily: {},
    answerIssues: {},
    answerOverrides: {},
  };
}

function defaultRecord() {
  return {
    attempts: 0,
    correct: 0,
    wrong: 0,
    practiceAttempts: 0,
    examAttempts: 0,
    examCorrect: 0,
    lastSelected: "",
    lastCorrect: false,
    firstAnswered: "",
    lastAnswered: "",
    correctStreak: 0,
    wrongStreak: 0,
    history: [],
  };
}

function defaultProfileState() {
  return {
    currentProfileId: DEFAULT_PROFILE_ID,
    profiles: [
      {
        id: DEFAULT_PROFILE_ID,
        name: "默认用户",
        createdAt: new Date().toISOString(),
      },
    ],
  };
}

function loadProfiles() {
  let state = null;
  try {
    state = JSON.parse(localStorage.getItem(PROFILE_KEY) || "null");
  } catch {
    state = null;
  }

  if (!state || !Array.isArray(state.profiles) || !state.profiles.length) {
    state = defaultProfileState();
    const legacyRaw = localStorage.getItem(STORE_KEY);
    const targetKey = profileStoreKey(state.currentProfileId);
    if (!localStorage.getItem(targetKey)) {
      let migrated = defaultStore();
      if (legacyRaw) {
        try {
          migrated = migrateStore(JSON.parse(legacyRaw));
        } catch {
          migrated = defaultStore();
        }
      }
      localStorage.setItem(targetKey, JSON.stringify(migrated));
    }
    saveProfileState(state);
    return state;
  }

  state.profiles = state.profiles
    .filter((profile) => profile && profile.id)
    .map((profile) => ({
      id: String(profile.id),
      name: String(profile.name || "未命名用户"),
      createdAt: profile.createdAt || new Date().toISOString(),
    }));
  if (!state.profiles.length) state = defaultProfileState();
  if (!state.profiles.some((profile) => profile.id === state.currentProfileId)) {
    state.currentProfileId = state.profiles[0].id;
  }
  saveProfileState(state);
  return state;
}

function saveProfileState(state = profileState) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(state));
}

function profileStoreKey(profileId = currentProfileId()) {
  return `${STORE_KEY}_${profileId}`;
}

function currentProfileId() {
  return profileState?.currentProfileId || DEFAULT_PROFILE_ID;
}

function currentProfile() {
  return profileState.profiles.find((profile) => profile.id === currentProfileId()) || profileState.profiles[0];
}

function currentProfileName() {
  return currentProfile()?.name || "默认用户";
}

function loadStore(profileId = currentProfileId()) {
  const key = profileStoreKey(profileId);
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "{}");
    const store = migrateStore(raw);
    if (raw.version !== STORE_VERSION) {
      localStorage.setItem(key, JSON.stringify(store));
    }
    return store;
  } catch {
    const store = defaultStore();
    localStorage.setItem(key, JSON.stringify(store));
    return store;
  }
}

function migrateStore(rawStore) {
  const base = defaultStore();
  const store = { ...base, ...(rawStore || {}) };
  store.version = STORE_VERSION;
  store.records = store.records && typeof store.records === "object" ? store.records : {};
  store.mistakes = store.mistakes && typeof store.mistakes === "object" ? store.mistakes : {};
  store.exams = Array.isArray(store.exams) ? store.exams : [];
  store.daily = store.daily && typeof store.daily === "object" ? store.daily : {};
  store.answerIssues = store.answerIssues && typeof store.answerIssues === "object" ? store.answerIssues : {};
  store.answerOverrides = store.answerOverrides && typeof store.answerOverrides === "object" ? store.answerOverrides : {};

  Object.keys(store.records).forEach((id) => {
    const oldRecord = store.records[id] || {};
    const record = { ...defaultRecord(), ...oldRecord };
    record.attempts = Number(record.attempts || 0);
    record.correct = Number(record.correct || 0);
    record.wrong = Number(record.wrong || 0);
    record.practiceAttempts = Number(record.practiceAttempts || 0);
    record.examAttempts = Number(record.examAttempts || 0);
    record.examCorrect = Number(record.examCorrect || 0);
    if (!record.firstAnswered && record.lastAnswered) record.firstAnswered = record.lastAnswered;
    if (!Array.isArray(record.history)) record.history = [];
    record.history = record.history.slice(-10);
    store.records[id] = record;
  });

  Object.keys(store.mistakes).forEach((id) => {
    const oldMistake = store.mistakes[id] || {};
    store.mistakes[id] = {
      wrongCount: Number(oldMistake.wrongCount || oldMistake.wrong || 0),
      correctStreak: Number(oldMistake.correctStreak || 0),
      addedAt: oldMistake.addedAt || "",
      lastWrongAt: oldMistake.lastWrongAt || "",
      lastSelected: oldMistake.lastSelected || "",
    };
  });

  return store;
}

function saveStore() {
  localStorage.setItem(profileStoreKey(), JSON.stringify(userStore));
}

function getOriginalAnswer(question) {
  return question?.answer || "";
}

function getAnswerOverride(id) {
  return userStore.answerOverrides?.[id] || null;
}

function getCurrentAnswer(question) {
  return getAnswerOverride(question.id)?.answer || getOriginalAnswer(question);
}

function getAnswerText(question, answer) {
  if (!answer) return "未作答";
  return `${answer}．${question.options?.[answer] || ""}`;
}

function routeName() {
  return (location.hash || "#home").replace("#", "") || "home";
}

function render() {
  const route = routeName();
  document.querySelectorAll(".bottom-nav a").forEach((link) => {
    const isDetail = route.startsWith("question-") && link.dataset.route === "progress";
    link.classList.toggle("active", link.dataset.route === route || isDetail);
  });

  if (questionLoadError) {
    app.innerHTML = renderLoadError();
    return;
  }

  const renderers = {
    home: renderHome,
    practice: renderPractice,
    exam: renderExam,
    "exam-result": renderExamResult,
    mistakes: renderMistakes,
    progress: renderProgress,
    profiles: renderProfiles,
    stats: renderStats,
    search: renderSearch,
  };
  if (route.startsWith("question-")) {
    app.innerHTML = renderQuestionDetail(route.replace("question-", ""));
    return;
  }
  app.innerHTML = (renderers[route] || renderHome)();
}

function renderLoadError() {
  return `
    <section class="empty-state">
      <h2>题库未加载</h2>
      <p>${escapeHtml(questionLoadError || QUESTION_LOAD_HELP)}</p>
      <p class="muted">请通过部署后的公网 HTTPS 链接访问；本地调试时需先在项目根目录启动静态 HTTP 服务。</p>
      <div class="actions">
        <button class="button" type="button" data-action="reload-questions">重新加载</button>
      </div>
    </section>
  `;
}

function renderHome() {
  const stats = getStats();
  return `
    <section class="page">
      <section class="panel profile-bar">
        <div>
          <span class="muted">当前用户档案</span>
          <strong>${escapeHtml(currentProfileName())}</strong>
        </div>
        <button class="ghost-button" type="button" data-action="go" data-route="profiles">切换用户 / 管理用户</button>
      </section>
      <div class="grid four">
        ${statCard("题库总数", questions.length)}
        ${statCard("今日练习数", stats.today)}
        ${statCard("错题数", stats.mistakeCount)}
        ${statCard("最近考试", stats.latestExam ? `${stats.latestExam.score}/${stats.latestExam.total}` : "暂无")}
      </div>
      <section class="panel section">
        <h2 class="section-title">开始复习</h2>
        <div class="actions">
          <button class="button" type="button" data-action="home-practice">开始练习</button>
          <button class="button" type="button" data-action="start-exam">考试模式</button>
          <button class="ghost-button" type="button" data-action="go" data-route="mistakes">错题集</button>
          <button class="ghost-button" type="button" data-action="go" data-route="progress">学习进度</button>
          <button class="ghost-button" type="button" data-action="go" data-route="stats">统计分析</button>
          <button class="ghost-button" type="button" data-action="go" data-route="search">搜索题目</button>
        </div>
      </section>
      <section class="panel section">
        <h2 class="section-title">复习概览</h2>
        <div class="grid two">
          ${statCard("总做题数", stats.totalAttempts)}
          ${statCard("总正确率", `${stats.accuracy}%`)}
          ${statCard("已练习题目", stats.practiced)}
          ${statCard("未练习题目", stats.unpracticed)}
        </div>
      </section>
    </section>
  `;
}

function renderPractice() {
  if (!practiceSession) return renderPracticeSetup();
  if (!practiceSession.ids.length) {
    return `
      <section class="empty-state">
        <h2>暂无可练习题目</h2>
        <p>当前模式没有找到题目。</p>
        <button class="button" type="button" data-action="reset-practice">重新选择</button>
      </section>
    `;
  }

  const qid = practiceSession.ids[practiceSession.index];
  const question = questionMap.get(qid);
  const saved = practiceSession.answers[qid] || {};
  const progress = Math.round(((practiceSession.index + 1) / practiceSession.ids.length) * 100);
  const feedback = saved.submitted ? renderPracticeFeedback(question, saved) : "";

  return `
    <section class="page">
      <section class="question-panel">
        <div class="question-meta">
          <span class="badge">${escapeHtml(practiceSession.title)}</span>
          <span>第 ${practiceSession.index + 1} / ${practiceSession.ids.length} 题</span>
          <span>题号 ${escapeHtml(question.id)}</span>
        </div>
        <div class="progress-bar"><span style="width:${progress}%"></span></div>
        ${renderQuestion(question, saved.selected, saved.submitted, true)}
        ${feedback}
        <div class="question-actions">
          <button class="ghost-button" type="button" data-action="practice-prev" ${practiceSession.index === 0 ? "disabled" : ""}>上一题</button>
          <button class="button" type="button" data-action="practice-submit" ${saved.submitted ? "disabled" : ""}>提交本题</button>
          <button class="ghost-button" type="button" data-action="practice-next" ${practiceSession.index >= practiceSession.ids.length - 1 ? "disabled" : ""}>下一题</button>
          <button class="ghost-button" type="button" data-action="reset-practice">重新选题</button>
        </div>
      </section>
    </section>
  `;
}

function renderPracticeSetup() {
  const mistakeCount = Object.keys(userStore.mistakes || {}).length;
  const progress = getProgressStats();
  return `
    <section class="page">
      <section class="panel section">
        <h2 class="section-title">练习模式</h2>
        <form class="form-grid" data-form="practice-setup">
          <div class="field">
            <label for="practice-mode">练习方式</label>
            <select id="practice-mode" name="mode">
              <option value="ordered">顺序练习</option>
              <option value="random">随机练习</option>
              <option value="unattempted">未做题练习（${progress.unattempted}）</option>
              <option value="mistakes">错题练习（${mistakeCount}）</option>
              <option value="weak">薄弱题练习（${progress.weak}）</option>
              <option value="exam-unseen">考试未覆盖题练习（${progress.examUnseen}）</option>
              <option value="mastered">已掌握题复习（${progress.mastered}）</option>
            </select>
          </div>
          <div class="field">
            <label for="practice-size">题量</label>
            <select id="practice-size" name="size">
              <option value="10">10题</option>
              <option value="20">20题</option>
              <option value="50">50题</option>
              <option value="all">全部</option>
            </select>
          </div>
          <button class="button" type="submit">开始</button>
        </form>
      </section>
    </section>
  `;
}

function renderQuestion(question, selected, submitted, revealAnswer) {
  const currentAnswer = getCurrentAnswer(question);
  const images = (question.images || [])
    .map((path) => `<img src="${escapeAttr(path)}" alt="题号 ${escapeAttr(question.id)} 的配图" loading="lazy" />`)
    .join("");
  const optionButtons = ["A", "B", "C"].map((label) => {
    const isSelected = selected === label;
    const isCorrect = submitted && revealAnswer && currentAnswer === label;
    const isWrong = submitted && revealAnswer && isSelected && currentAnswer !== label;
    const classes = ["option-button", isSelected ? "selected" : "", isCorrect ? "correct" : "", isWrong ? "wrong" : ""]
      .filter(Boolean)
      .join(" ");
    return `
      <button class="${classes}" type="button" data-action="select-option" data-option="${label}" ${submitted ? "disabled" : ""}>
        <strong>${label}</strong>
        <span>${escapeHtml(question.options[label] || "")}</span>
      </button>
    `;
  }).join("");

  return `
    <p class="question-text">${escapeHtml(question.question)}</p>
    ${images ? `<div class="question-images">${images}</div>` : ""}
    <div class="options">${optionButtons}</div>
  `;
}

function renderPracticeFeedback(question, saved) {
  const currentAnswer = getCurrentAnswer(question);
  const record = getRecord(question.id);
  const state = getQuestionState(question);
  const issue = userStore.answerIssues[question.id];
  if (saved.correct) {
    return `
      <div class="feedback ok">
        回答正确。你的选择：${escapeHtml(getAnswerText(question, saved.selected))}。
        本题历史：${record.attempts} 次，正确率 ${getAccuracy(record)}%，${state.mastered ? "已掌握" : "未达到掌握标准"}。
      </div>
      ${renderAnswerTools(question, issue)}
    `;
  }
  return `
    <div class="feedback bad">
      回答错误。你的选择：${escapeHtml(getAnswerText(question, saved.selected))}；正确答案：${escapeHtml(getAnswerText(question, currentAnswer))}。
      本题历史：${record.attempts} 次，正确率 ${getAccuracy(record)}%，${state.mastered ? "已掌握" : "未达到掌握标准"}。
    </div>
    ${renderAnswerTools(question, issue)}
  `;
}

function renderAnswerTools(question, issue) {
  return `
    <div class="actions">
      <button class="ghost-button small" type="button" data-action="mark-answer-issue" data-id="${escapeAttr(question.id)}">标记答案存疑</button>
      ${issue ? `<button class="ghost-button small" type="button" data-action="clear-answer-issue" data-id="${escapeAttr(question.id)}">取消存疑</button>` : ""}
      <button class="ghost-button small" type="button" data-action="override-answer" data-id="${escapeAttr(question.id)}">修改本题正确答案</button>
      ${getAnswerOverride(question.id) ? `<button class="ghost-button small" type="button" data-action="remove-override" data-id="${escapeAttr(question.id)}">恢复原始答案</button>` : ""}
    </div>
  `;
}

function renderExam() {
  if (!examSession) {
    return `
      <section class="page">
        <section class="panel section">
          <h2 class="section-title">考试模式</h2>
          <p class="muted">每次抽取 ${EXAM_SIZE} 道选择题，每题 1 分，总分 ${EXAM_SIZE} 分。考试过程中不显示正确答案。</p>
          <form class="form-grid" data-form="exam-setup">
            <div class="field">
              <label for="exam-strategy">抽题策略</label>
              <select id="exam-strategy" name="strategy">
                <option value="coverage">覆盖优先考试（默认）</option>
                <option value="weak">薄弱题强化考试</option>
                <option value="random">完全随机考试</option>
              </select>
            </div>
            <button class="button" type="submit">开始考试</button>
          </form>
        </section>
      </section>
    `;
  }

  const qid = examSession.ids[examSession.index];
  const question = questionMap.get(qid);
  const selected = examSession.answers[qid] || "";
  const answeredCount = Object.values(examSession.answers).filter(Boolean).length;
  const remaining = examSession.ids.length - answeredCount;
  const progress = Math.round(((examSession.index + 1) / examSession.ids.length) * 100);

  return `
    <section class="page">
      <section class="question-panel">
        <div class="question-meta">
          <span class="badge">考试模式</span>
          <span>${escapeHtml(examSession.strategyName)}</span>
          <span>第 ${examSession.index + 1} / ${examSession.ids.length} 题</span>
          <span>剩余 ${remaining} 题</span>
        </div>
        ${renderExamComposition(examSession.composition)}
        <div class="progress-bar"><span style="width:${progress}%"></span></div>
        ${renderQuestion(question, selected, false, false)}
        <div class="question-actions">
          <button class="ghost-button" type="button" data-action="exam-prev" ${examSession.index === 0 ? "disabled" : ""}>上一题</button>
          <button class="ghost-button" type="button" data-action="exam-next" ${examSession.index >= examSession.ids.length - 1 ? "disabled" : ""}>下一题</button>
          <button class="danger-button" type="button" data-action="finish-exam">交卷</button>
        </div>
      </section>
    </section>
  `;
}

function renderExamComposition(composition) {
  if (!composition) return "";
  return `
    <div class="mini-metrics">
      <span>未做题 ${composition.unattempted}</span>
      <span>错题 ${composition.mistakes}</span>
      <span>已掌握 ${composition.mastered}</span>
      <span>考试未出现 ${composition.examUnseen}</span>
    </div>
  `;
}

function renderExamResult() {
  const result = lastExamResult || userStore.exams[userStore.exams.length - 1];
  if (!result) {
    return `
      <section class="empty-state">
        <h2>暂无考试结果</h2>
        <button class="button" type="button" data-action="go" data-route="exam">去考试</button>
      </section>
    `;
  }
  const wrongList = (result.wrongIds || []).map((id) => {
    const question = questionMap.get(id);
    if (!question) return "";
    return `
      <article class="list-item">
        <p class="list-item-title">${escapeHtml(id)}．${escapeHtml(question.question)}</p>
        <p class="muted">正确答案：${escapeHtml(getAnswerText(question, getCurrentAnswer(question)))}</p>
      </article>
    `;
  }).join("");
  const allList = (result.allResults || []).map((item) => {
    const question = questionMap.get(item.id);
    if (!question) return "";
    return `
      <article class="list-item compact">
        <p class="list-item-title">${escapeHtml(item.id)}．${escapeHtml(question.question)}</p>
        <p class="muted">
          你的答案：${escapeHtml(getAnswerText(question, item.selected))}；
          正确答案：${escapeHtml(getAnswerText(question, item.correctAnswer))}；
          ${item.correct ? "正确" : "错误"}；历史正确率 ${item.historyAccuracy || 0}%
        </p>
      </article>
    `;
  }).join("");

  return `
    <section class="page">
      <section class="result-score">
        <span>本次得分</span>
        <strong>${result.score}/${result.total}</strong>
        <span>${escapeHtml(result.strategyName || "考试")}；正确率 ${result.accuracy}%</span>
      </section>
      <div class="grid four">
        ${statCard("正确题数", result.correct)}
        ${statCard("错误题数", result.wrong)}
        ${statCard("错题数量", (result.wrongIds || []).length)}
        ${statCard("新覆盖题", result.newExamCoverageCount || 0)}
        ${statCard("第一次做", result.firstTimeCount || 0)}
        ${statCard("以前做过", result.previouslyDoneCount || 0)}
        ${statCard("以前错过", result.previouslyWrongCount || 0)}
        ${statCard("覆盖率变化", `${result.coverageBefore || 0}% -> ${result.coverageAfter || 0}%`)}
      </div>
      <section class="panel section">
        <h2 class="section-title">本次错题</h2>
        <div class="actions">
          <button class="button" type="button" data-action="start-exam">重考一次</button>
          <button class="ghost-button" type="button" data-action="practice-exam-wrong" ${(result.wrongIds || []).length ? "" : "disabled"}>练习本次错题</button>
          <button class="ghost-button" type="button" data-action="go" data-route="home">返回首页</button>
        </div>
        <div class="list">${wrongList || '<p class="muted">本次没有错题。</p>'}</div>
      </section>
      <section class="panel section">
        <h2 class="section-title">本次全部题目</h2>
        <div class="list">${allList || '<p class="muted">暂无明细。</p>'}</div>
      </section>
    </section>
  `;
}

function renderMistakes() {
  const mistakeIds = Object.keys(userStore.mistakes || {}).filter((id) => questionMap.has(id));
  const items = mistakeIds.map((id) => {
    const question = questionMap.get(id);
    const mistake = userStore.mistakes[id];
    return `
      <article class="list-item">
        <p class="list-item-title">${escapeHtml(id)}．${escapeHtml(question.question)}</p>
        <p class="muted">错误次数：${mistake.wrongCount || 0}；连续答对：${mistake.correctStreak || 0}；当前正确答案：${escapeHtml(getAnswerText(question, getCurrentAnswer(question)))}</p>
        <div class="actions">
          <button class="button small" type="button" data-action="practice-one" data-id="${escapeAttr(id)}">重新练习</button>
          <button class="ghost-button small" type="button" data-action="open-question" data-id="${escapeAttr(id)}">查看详情</button>
          <button class="ghost-button small" type="button" data-action="remove-mistake" data-id="${escapeAttr(id)}">移出错题</button>
        </div>
      </article>
    `;
  }).join("");

  return `
    <section class="page">
      <section class="panel section">
        <h2 class="section-title">错题集</h2>
        <div class="actions">
          <button class="button" type="button" data-action="practice-mistakes" ${mistakeIds.length ? "" : "disabled"}>重新练习错题</button>
          <button class="danger-button" type="button" data-action="clear-mistakes" ${mistakeIds.length ? "" : "disabled"}>清空错题集</button>
        </div>
      </section>
      <section class="list">
        ${items || '<div class="empty-state"><h2>暂无错题</h2><p>练习或考试中的错题会自动加入这里。</p></div>'}
      </section>
    </section>
  `;
}

function renderProgress() {
  const stats = getProgressStats();
  const ids = filterQuestionIds(progressFilter);
  const recent = recentSevenDays();
  const maxDaily = Math.max(...recent.map((day) => day.count), 1);
  const mapItems = ids.map((id) => {
    const question = questionMap.get(id);
    const state = getQuestionState(question);
    const classes = ["map-tile", `state-${state.status}`, state.examSeen ? "exam-seen" : "", state.issue ? "issue" : ""]
      .filter(Boolean)
      .join(" ");
    return `
      <button class="${classes}" type="button" data-action="open-question" data-id="${escapeAttr(id)}" title="题号 ${escapeAttr(id)}">
        ${escapeHtml(id)}
      </button>
    `;
  }).join("");

  return `
    <section class="page">
      <section class="panel section">
        <h2 class="section-title">总览卡片</h2>
        <div class="grid four">
          ${statCard("题库总数", stats.total)}
          ${statCard("已做题数", stats.done)}
          ${statCard("未做题数", stats.unattempted)}
          ${statCard("总覆盖率", `${stats.coverage}%`)}
          ${statCard("已掌握题数", stats.mastered)}
          ${statCard("薄弱题数", stats.weak)}
          ${statCard("错题数", stats.mistakes)}
          ${statCard("考试出现过", stats.examSeen)}
          ${statCard("考试未出现", stats.examUnseen)}
          ${statCard("答案存疑", stats.issueCount)}
          ${statCard("本地修正", stats.overrideCount)}
          ${statCard("最近考试", stats.latestExam ? `${stats.latestExam.score}/${stats.latestExam.total}` : "暂无")}
        </div>
      </section>

      <section class="panel section">
        <h2 class="section-title">覆盖率进度条</h2>
        ${metricBar("总覆盖率", stats.coverage, `${stats.done}/${stats.total}`)}
        ${metricBar("考试覆盖率", stats.total ? roundPercent(stats.examSeen, stats.total) : 0, `${stats.examSeen}/${stats.total}`)}
      </section>

      <section class="panel section">
        <h2 class="section-title">最近7天每日做题数量</h2>
        <div class="daily-bars">
          ${recent.map((day) => `
            <div class="daily-bar">
              <span style="height:${Math.max(8, Math.round((day.count / maxDaily) * 88))}px"></span>
              <strong>${day.count}</strong>
              <em>${escapeHtml(day.label)}</em>
            </div>
          `).join("")}
        </div>
      </section>

      <section class="panel section">
        <h2 class="section-title">题目地图</h2>
        <div class="legend">
          <span><i class="legend-box state-unattempted"></i>未做</span>
          <span><i class="legend-box state-mastered"></i>已掌握</span>
          <span><i class="legend-box state-done"></i>做过不稳定</span>
          <span><i class="legend-box state-weak"></i>错题/薄弱</span>
          <span><i class="legend-box exam-seen"></i>蓝色边框：考试出现过</span>
        </div>
        <div class="field">
          <label for="progress-filter">筛选器</label>
          <select id="progress-filter" data-action="progress-filter">
            ${progressFilterOption("all", "全部")}
            ${progressFilterOption("unattempted", "未做")}
            ${progressFilterOption("done", "已做")}
            ${progressFilterOption("mastered", "已掌握")}
            ${progressFilterOption("weak", "薄弱题")}
            ${progressFilterOption("mistakes", "错题")}
            ${progressFilterOption("exam-seen", "考试出现过")}
            ${progressFilterOption("exam-unseen", "考试未出现过")}
            ${progressFilterOption("issues", "答案存疑题")}
          </select>
        </div>
        <div class="question-map">${mapItems || '<p class="muted">当前筛选没有题目。</p>'}</div>
      </section>
    </section>
  `;
}

function renderProfiles() {
  const profileItems = profileState.profiles.map((profile) => {
    const isCurrent = profile.id === currentProfileId();
    const store = loadStore(profile.id);
    const summary = summarizeStore(store);
    return `
      <article class="list-item">
        <p class="list-item-title">
          ${escapeHtml(profile.name)}
          ${isCurrent ? '<span class="badge">当前</span>' : ""}
        </p>
        <p class="muted">创建时间：${formatDateTime(profile.createdAt)}；已做 ${summary.practiced} 题；考试 ${summary.examCount} 次；错题 ${summary.mistakeCount} 道</p>
        <div class="actions">
          <button class="button small" type="button" data-action="switch-profile" data-id="${escapeAttr(profile.id)}" ${isCurrent ? "disabled" : ""}>切换到此用户</button>
          <button class="danger-button small" type="button" data-action="delete-profile" data-id="${escapeAttr(profile.id)}">删除用户</button>
        </div>
      </article>
    `;
  }).join("");

  return `
    <section class="page">
      <section class="panel section">
        <h2 class="section-title">用户档案</h2>
        <p class="muted">题库是公共数据；做题记录、错题集、考试历史、答案存疑和本地修正答案都保存在当前用户档案中。</p>
        <form class="form-grid" data-form="profile-create">
          <div class="field">
            <label for="profile-name">新用户名称</label>
            <input id="profile-name" name="name" type="text" placeholder="如 张三、李四" maxlength="30" required />
          </div>
          <button class="button" type="submit">新建用户档案</button>
        </form>
      </section>
      <section class="list">${profileItems}</section>
      <section class="panel section">
        <h2 class="section-title">使用提醒</h2>
        <p class="muted">每个人用自己的手机或电脑打开链接时，数据天然隔离。多人共用同一台设备和同一个浏览器时，请先切换或新建用户档案。</p>
      </section>
    </section>
  `;
}

function summarizeStore(store) {
  return {
    practiced: Object.values(store.records || {}).filter((record) => record.attempts > 0).length,
    examCount: Array.isArray(store.exams) ? store.exams.length : 0,
    mistakeCount: Object.keys(store.mistakes || {}).length,
  };
}

function progressFilterOption(value, label) {
  return `<option value="${value}" ${progressFilter === value ? "selected" : ""}>${label}</option>`;
}

function metricBar(label, percent, detail) {
  return `
    <div class="metric-row">
      <div><strong>${escapeHtml(label)}</strong><span>${escapeHtml(detail)}</span></div>
      <div class="progress-bar"><span style="width:${clamp(percent, 0, 100)}%"></span></div>
      <b>${clamp(percent, 0, 100)}%</b>
    </div>
  `;
}

function recentSevenDays() {
  const days = [];
  const now = new Date();
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = new Date(now);
    date.setDate(now.getDate() - offset);
    const key = dateKey(date);
    days.push({
      key,
      label: `${date.getMonth() + 1}/${date.getDate()}`,
      count: userStore.daily[key] || 0,
    });
  }
  return days;
}

function renderQuestionDetail(id) {
  const question = questionMap.get(id);
  if (!question) {
    return `<section class="empty-state"><h2>未找到题目</h2><button class="button" type="button" data-action="go" data-route="progress">返回进度</button></section>`;
  }
  const state = getQuestionState(question);
  const record = state.record;
  const issue = userStore.answerIssues[id];
  const override = getAnswerOverride(id);
  const history = [...(record.history || [])].reverse().map((item) => `
    <article class="history-item ${item.correct ? "ok" : "bad"}">
      <strong>${escapeHtml(item.mode === "exam" ? "考试" : "练习")}</strong>
      <span>选择 ${escapeHtml(item.selected || "未作答")}；判题答案 ${escapeHtml(item.correctAnswer)}；${item.correct ? "正确" : "错误"}</span>
      <em>${formatDateTime(item.time)}</em>
    </article>
  `).join("");

  return `
    <section class="page">
      <section class="question-panel">
        <div class="question-meta">
          <span class="badge">题号 ${escapeHtml(id)}</span>
          <span>${stateLabel(state)}</span>
          ${state.examSeen ? "<span>考试出现过</span>" : "<span>考试未出现过</span>"}
          ${issue ? "<span>答案存疑</span>" : ""}
          ${override ? "<span>已本地修正答案</span>" : ""}
        </div>
        ${renderQuestion(question, "", false, false)}
      </section>
      <section class="panel section">
        <h2 class="section-title">题目详情</h2>
        <div class="detail-grid">
          ${detailItem("原始答案", getAnswerText(question, getOriginalAnswer(question)))}
          ${detailItem("当前判题答案", getAnswerText(question, getCurrentAnswer(question)))}
          ${detailItem("本地修正答案", override ? `${getAnswerText(question, override.answer)}；${override.note || "无备注"}` : "无")}
          ${detailItem("总做题次数", record.attempts)}
          ${detailItem("答对次数", record.correct)}
          ${detailItem("答错次数", record.wrong)}
          ${detailItem("正确率", `${state.accuracy}%`)}
          ${detailItem("练习次数", record.practiceAttempts)}
          ${detailItem("考试出现次数", record.examAttempts)}
          ${detailItem("最近一次选择", record.lastSelected || "无")}
          ${detailItem("最近一次是否正确", record.attempts ? (record.lastCorrect ? "正确" : "错误") : "无")}
          ${detailItem("最近答题时间", record.lastAnswered ? formatDateTime(record.lastAnswered) : "无")}
        </div>
        ${issue ? `<p class="feedback bad">答案存疑：${escapeHtml(issue.reason || "未填写原因")}；${formatDateTime(issue.createdAt)}</p>` : ""}
        <div class="actions">
          <button class="button" type="button" data-action="practice-one" data-id="${escapeAttr(id)}">练习本题</button>
          <button class="ghost-button" type="button" data-action="mark-answer-issue" data-id="${escapeAttr(id)}">标记答案存疑</button>
          ${issue ? `<button class="ghost-button" type="button" data-action="clear-answer-issue" data-id="${escapeAttr(id)}">取消存疑</button>` : ""}
          <button class="ghost-button" type="button" data-action="override-answer" data-id="${escapeAttr(id)}">修改本题正确答案</button>
          ${override ? `<button class="ghost-button" type="button" data-action="remove-override" data-id="${escapeAttr(id)}">删除本地修正</button>` : ""}
          <button class="ghost-button" type="button" data-action="go" data-route="progress">返回进度</button>
        </div>
      </section>
      <section class="panel section">
        <h2 class="section-title">最近10次答题历史</h2>
        <div class="history-list">${history || '<p class="muted">暂无答题历史。</p>'}</div>
      </section>
    </section>
  `;
}

function detailItem(label, value) {
  return `<article><span>${escapeHtml(label)}</span><strong>${escapeHtml(String(value))}</strong></article>`;
}

function stateLabel(state) {
  if (state.record.attempts === 0) return "未做";
  if (state.mastered) return "已掌握";
  if (state.weak || state.hasMistake) return "错题/薄弱";
  return "做过但不稳定";
}

function renderStats() {
  const stats = getStats();
  const history = [...(userStore.exams || [])].reverse().map((exam) => `
    <article class="list-item">
      <p class="list-item-title">${formatDateTime(exam.date)}：${exam.score}/${exam.total} 分</p>
      <p class="muted">正确率 ${exam.accuracy}%；错题 ${exam.wrong} 道</p>
    </article>
  `).join("");

  return `
    <section class="page">
      <div class="grid four">
        ${statCard("总做题数", stats.totalAttempts)}
        ${statCard("总正确率", `${stats.accuracy}%`)}
        ${statCard("已练习题目", stats.practiced)}
        ${statCard("未练习题目", stats.unpracticed)}
        ${statCard("错题数量", stats.mistakeCount)}
        ${statCard("最近考试成绩", stats.latestExam ? `${stats.latestExam.score}/${stats.latestExam.total}` : "暂无")}
      </div>
      <section class="panel section">
        <h2 class="section-title">考试历史</h2>
        <div class="list">${history || '<p class="muted">暂无考试记录。</p>'}</div>
      </section>
      <section class="panel section">
        <h2 class="section-title">学习记录备份</h2>
        <p class="muted">当前用户：${escapeHtml(currentProfileName())}。学习记录保存在当前浏览器 localStorage 中，不会自动同步到其他设备。换手机或清缓存前请先导出。</p>
        <div class="actions">
          <button class="button" type="button" data-action="export-store">导出当前用户学习记录</button>
          <button class="ghost-button" type="button" data-action="import-store">导入到当前用户</button>
          <button class="danger-button" type="button" data-action="clear-store">清空当前用户学习记录</button>
          <input id="import-store-file" type="file" accept="application/json,.json" data-action="import-store-file" hidden />
        </div>
        <div class="actions">
          <button class="ghost-button" type="button" data-action="export-all-stores">导出全部用户档案</button>
          <button class="ghost-button" type="button" data-action="import-all-stores">导入全部用户档案</button>
          <input id="import-all-store-file" type="file" accept="application/json,.json" data-action="import-all-store-file" hidden />
        </div>
      </section>
    </section>
  `;
}

function renderSearch() {
  return `
    <section class="page">
      <section class="panel section">
        <h2 class="section-title">搜索题目</h2>
        <form class="form-grid" data-form="search">
          <div class="field">
            <label for="search-keyword">题号或关键词</label>
            <input id="search-keyword" name="keyword" type="search" placeholder="如 001 或 无人机" />
          </div>
          <div class="field">
            <label for="answer-filter">答案筛选</label>
            <select id="answer-filter" name="answer">
              <option value="">全部答案</option>
              <option value="A">答案 A</option>
              <option value="B">答案 B</option>
              <option value="C">答案 C</option>
            </select>
          </div>
          <div class="field">
            <label for="issue-filter">答案状态</label>
            <select id="issue-filter" name="issue">
              <option value="">全部</option>
              <option value="issues">仅答案存疑</option>
            </select>
          </div>
          <button class="button" type="submit">搜索</button>
        </form>
      </section>
      <section id="search-results" class="list"></section>
    </section>
  `;
}

function renderSearchResults(results) {
  const target = document.getElementById("search-results");
  if (!target) return;
  if (!results.length) {
    target.innerHTML = '<div class="empty-state"><h2>没有找到题目</h2></div>';
    return;
  }
  target.innerHTML = results.slice(0, 120).map((question) => `
      <article class="list-item">
        <p class="list-item-title">${escapeHtml(question.id)}．${escapeHtml(question.question)}</p>
      <p class="muted">当前答案：${escapeHtml(getCurrentAnswer(question))}；原始答案：${escapeHtml(getOriginalAnswer(question))}；A ${escapeHtml(question.options.A || "")}；B ${escapeHtml(question.options.B || "")}；C ${escapeHtml(question.options.C || "")}</p>
      <div class="actions">
        <button class="button small" type="button" data-action="practice-one" data-id="${escapeAttr(question.id)}">练习此题</button>
        <button class="ghost-button small" type="button" data-action="open-question" data-id="${escapeAttr(question.id)}">查看详情</button>
      </div>
    </article>
  `).join("");
}

function handleClick(event) {
  const target = event.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;

  if (action === "go") navigate(target.dataset.route || "home");
  if (action === "reload-questions") reloadQuestions();
  if (action === "home-practice") {
    practiceSession = null;
    navigate("practice");
  }
  if (action === "reset-practice") {
    practiceSession = null;
    render();
  }
  if (action === "select-option") selectOption(target.dataset.option);
  if (action === "practice-submit") submitPracticeAnswer();
  if (action === "practice-prev") movePractice(-1);
  if (action === "practice-next") movePractice(1);
  if (action === "start-exam") startExam();
  if (action === "exam-prev") moveExam(-1);
  if (action === "exam-next") moveExam(1);
  if (action === "finish-exam") finishExam();
  if (action === "practice-mistakes") startMistakePractice();
  if (action === "practice-one") startSpecificPractice([target.dataset.id], "单题练习");
  if (action === "remove-mistake") removeMistake(target.dataset.id);
  if (action === "clear-mistakes") clearMistakes();
  if (action === "practice-exam-wrong") practiceExamWrong();
  if (action === "open-question") navigate(`question-${target.dataset.id}`);
  if (action === "mark-answer-issue") markAnswerIssue(target.dataset.id);
  if (action === "clear-answer-issue") clearAnswerIssue(target.dataset.id);
  if (action === "override-answer") overrideAnswer(target.dataset.id);
  if (action === "remove-override") removeAnswerOverride(target.dataset.id);
  if (action === "export-store") exportStore();
  if (action === "import-store") document.getElementById("import-store-file")?.click();
  if (action === "export-all-stores") exportAllStores();
  if (action === "import-all-stores") document.getElementById("import-all-store-file")?.click();
  if (action === "clear-store") clearLearningStore();
  if (action === "switch-profile") switchProfile(target.dataset.id);
  if (action === "delete-profile") deleteProfile(target.dataset.id);
}

function handleChange(event) {
  const target = event.target.closest("[data-action='select-option']");
  if (target) selectOption(target.dataset.option);
  const progressTarget = event.target.closest("[data-action='progress-filter']");
  if (progressTarget) {
    progressFilter = progressTarget.value;
    render();
  }
  const importTarget = event.target.closest("[data-action='import-store-file']");
  if (importTarget && importTarget.files && importTarget.files[0]) importStoreFile(importTarget.files[0]);
  const importAllTarget = event.target.closest("[data-action='import-all-store-file']");
  if (importAllTarget && importAllTarget.files && importAllTarget.files[0]) importAllProfilesFile(importAllTarget.files[0]);
}

function handleSubmit(event) {
  const form = event.target;
  if (!form.dataset.form) return;
  event.preventDefault();
  const data = new FormData(form);
  if (form.dataset.form === "practice-setup") {
    startPractice(data.get("mode"), data.get("size"));
  }
  if (form.dataset.form === "exam-setup") {
    startExam(data.get("strategy") || "coverage");
  }
  if (form.dataset.form === "profile-create") {
    createProfile(String(data.get("name") || "").trim());
  }
  if (form.dataset.form === "search") {
    const keyword = String(data.get("keyword") || "").trim().toLowerCase();
    const answer = String(data.get("answer") || "").trim().toUpperCase();
    const issue = String(data.get("issue") || "");
    const results = questions.filter((question) => {
      const keywordMatched = !keyword
        || question.id.toLowerCase().includes(keyword)
        || question.question.toLowerCase().includes(keyword);
      const answerMatched = !answer || getCurrentAnswer(question) === answer;
      const issueMatched = issue !== "issues" || Boolean(userStore.answerIssues[question.id]);
      return keywordMatched && answerMatched && issueMatched;
    });
    renderSearchResults(results);
  }
}

async function reloadQuestions() {
  await loadQuestions(true);
  render();
}

function navigate(route) {
  location.hash = route;
}

function createSessionId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function startPractice(mode = "ordered", size = "10") {
  let ids = questions.map((question) => question.id);
  let title = "顺序练习";
  if (mode === "random") {
    ids = shuffle(ids);
    title = "随机练习";
  }
  if (mode === "mistakes") {
    ids = Object.keys(userStore.mistakes || {}).filter((id) => questionMap.has(id));
    title = "错题练习";
  }
  if (mode === "unattempted") {
    ids = filterQuestionIds("unattempted");
    title = "未做题练习";
  }
  if (mode === "weak") {
    ids = filterQuestionIds("weak");
    title = "薄弱题练习";
  }
  if (mode === "exam-unseen") {
    ids = filterQuestionIds("exam-unseen");
    title = "考试未覆盖题练习";
  }
  if (mode === "mastered") {
    ids = filterQuestionIds("mastered");
    title = "已掌握题复习";
  }
  if (size !== "all") ids = ids.slice(0, Number(size));
  practiceSession = {
    title,
    ids,
    index: 0,
    answers: {},
    sessionId: createSessionId("practice"),
  };
  navigate("practice");
  render();
}

function startSpecificPractice(ids, title) {
  practiceSession = {
    title,
    ids: ids.filter((id) => questionMap.has(id)),
    index: 0,
    answers: {},
    sessionId: createSessionId("practice"),
  };
  navigate("practice");
  render();
}

function startMistakePractice() {
  const ids = Object.keys(userStore.mistakes || {}).filter((id) => questionMap.has(id));
  startSpecificPractice(ids, "错题练习");
}

function selectOption(option) {
  if (routeName() === "practice" && practiceSession) {
    const qid = practiceSession.ids[practiceSession.index];
    const saved = practiceSession.answers[qid] || {};
    if (saved.submitted) return;
    practiceSession.answers[qid] = { ...saved, selected: option };
    render();
  }
  if (routeName() === "exam" && examSession) {
    const qid = examSession.ids[examSession.index];
    examSession.answers[qid] = option;
    render();
  }
}

function submitPracticeAnswer() {
  if (!practiceSession) return;
  const qid = practiceSession.ids[practiceSession.index];
  const question = questionMap.get(qid);
  const saved = practiceSession.answers[qid] || {};
  if (!saved.selected) {
    alert("请先选择一个答案。");
    return;
  }
  if (saved.submitted) return;
  const correct = saved.selected === getCurrentAnswer(question);
  practiceSession.answers[qid] = { ...saved, submitted: true, correct };
  recordAnswer(question, saved.selected, correct, "practice", practiceSession.sessionId);
  saveStore();
  render();
}

function movePractice(delta) {
  if (!practiceSession) return;
  practiceSession.index = clamp(practiceSession.index + delta, 0, practiceSession.ids.length - 1);
  render();
}

function startExam(strategy = "coverage") {
  const ids = buildExamIds(strategy).slice(0, Math.min(EXAM_SIZE, questions.length));
  const preProgress = getProgressStats();
  const composition = getExamComposition(ids);
  examSession = {
    ids,
    index: 0,
    answers: {},
    startedAt: new Date().toISOString(),
    sessionId: createSessionId("exam"),
    strategy,
    strategyName: examStrategyName(strategy),
    composition,
    preCoveredCount: preProgress.done,
    firstTimeCount: composition.unattempted,
    previouslyDoneCount: ids.length - composition.unattempted,
    previouslyWrongCount: ids.filter((id) => getRecord(id).wrong > 0 || userStore.mistakes[id]).length,
    newExamCoverageCount: ids.filter((id) => getRecord(id).examAttempts === 0).length,
  };
  lastExamResult = null;
  navigate("exam");
  render();
}

function examStrategyName(strategy) {
  if (strategy === "weak") return "薄弱题强化考试";
  if (strategy === "random") return "完全随机考试";
  return "覆盖优先考试";
}

function buildExamIds(strategy) {
  const allIds = questions.map((question) => question.id);
  if (strategy === "random") return shuffle(allIds);
  if (strategy === "weak") {
    return pickByPriority([
      allIds.filter((id) => {
        const question = questionMap.get(id);
        const state = getQuestionState(question);
        return state.hasMistake || state.weak || (state.record.attempts > 0 && state.record.lastCorrect === false);
      }),
      allIds,
    ]);
  }
  return pickByPriority([
    allIds.filter((id) => getRecord(id).attempts === 0),
    allIds.filter((id) => getRecord(id).examAttempts === 0),
    allIds.filter((id) => getQuestionState(questionMap.get(id)).hasMistake),
    allIds.filter((id) => getQuestionState(questionMap.get(id)).weak),
    allIds,
  ]);
}

function pickByPriority(groups) {
  const picked = [];
  const seen = new Set();
  groups.forEach((group) => {
    shuffle(group).forEach((id) => {
      if (!seen.has(id)) {
        seen.add(id);
        picked.push(id);
      }
    });
  });
  return picked;
}

function getExamComposition(ids) {
  return ids.reduce((summary, id) => {
    const question = questionMap.get(id);
    const state = getQuestionState(question);
    if (state.record.attempts === 0) summary.unattempted += 1;
    if (state.hasMistake) summary.mistakes += 1;
    if (state.mastered) summary.mastered += 1;
    if (!state.examSeen) summary.examUnseen += 1;
    return summary;
  }, { unattempted: 0, mistakes: 0, mastered: 0, examUnseen: 0 });
}

function moveExam(delta) {
  if (!examSession) return;
  examSession.index = clamp(examSession.index + delta, 0, examSession.ids.length - 1);
  render();
}

function finishExam() {
  if (!examSession) return;
  const unanswered = examSession.ids.filter((id) => !examSession.answers[id]).length;
  const message = unanswered ? `还有 ${unanswered} 题未作答，确认交卷吗？` : "确认交卷吗？";
  if (!confirm(message)) return;

  let correct = 0;
  const wrongIds = [];
  const allResults = [];
  examSession.ids.forEach((id) => {
    const question = questionMap.get(id);
    const selected = examSession.answers[id] || "";
    const correctAnswer = getCurrentAnswer(question);
    const isCorrect = selected === correctAnswer;
    if (isCorrect) correct += 1;
    else wrongIds.push(id);
    recordAnswer(question, selected, isCorrect, "exam", examSession.sessionId);
    const record = getRecord(id);
    allResults.push({
      id,
      selected,
      correctAnswer,
      correct: isCorrect,
      historyAccuracy: getAccuracy(record),
    });
  });

  const total = examSession.ids.length;
  const wrong = total - correct;
  const afterCoveredCount = getProgressStats().done;
  lastExamResult = {
    date: new Date().toISOString(),
    strategy: examSession.strategy,
    strategyName: examSession.strategyName,
    score: correct,
    total,
    correct,
    wrong,
    accuracy: total ? Math.round((correct / total) * 100) : 0,
    wrongIds,
    allResults,
    firstTimeCount: examSession.firstTimeCount,
    previouslyDoneCount: examSession.previouslyDoneCount,
    previouslyWrongCount: examSession.previouslyWrongCount,
    newExamCoverageCount: examSession.newExamCoverageCount,
    preCoveredCount: examSession.preCoveredCount,
    afterCoveredCount,
    coverageBefore: questions.length ? Math.round((examSession.preCoveredCount / questions.length) * 100) : 0,
    coverageAfter: questions.length ? Math.round((afterCoveredCount / questions.length) * 100) : 0,
  };
  userStore.exams.push(lastExamResult);
  saveStore();
  examSession = null;
  navigate("exam-result");
  render();
}

function practiceExamWrong() {
  const result = lastExamResult || userStore.exams[userStore.exams.length - 1];
  if (!result || !result.wrongIds || !result.wrongIds.length) return;
  startSpecificPractice(result.wrongIds, "本次错题练习");
}

function createProfile(name) {
  if (!name) {
    alert("请输入用户名称。");
    return;
  }
  const profile = {
    id: createProfileId(),
    name,
    createdAt: new Date().toISOString(),
  };
  profileState.profiles.push(profile);
  localStorage.setItem(profileStoreKey(profile.id), JSON.stringify(defaultStore()));
  switchProfile(profile.id);
}

function createProfileId() {
  return `profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function switchProfile(id) {
  if (!profileState.profiles.some((profile) => profile.id === id)) return;
  profileState.currentProfileId = id;
  saveProfileState();
  userStore = loadStore(id);
  practiceSession = null;
  examSession = null;
  lastExamResult = null;
  progressFilter = "all";
  navigate("home");
  render();
}

function deleteProfile(id) {
  const profile = profileState.profiles.find((item) => item.id === id);
  if (!profile) return;
  if (profileState.profiles.length <= 1) {
    alert("至少需要保留一个用户档案，不能删除最后一个用户。");
    return;
  }
  if (!confirm(`确认删除用户档案“${profile.name}”吗？该用户的学习记录也会删除。`)) return;
  if (!confirm("删除后无法恢复。再次确认删除该用户档案吗？")) return;
  profileState.profiles = profileState.profiles.filter((item) => item.id !== id);
  localStorage.removeItem(profileStoreKey(id));
  if (profileState.currentProfileId === id) {
    profileState.currentProfileId = profileState.profiles[0].id;
    userStore = loadStore(profileState.currentProfileId);
  }
  saveProfileState();
  practiceSession = null;
  examSession = null;
  lastExamResult = null;
  render();
}

function markAnswerIssue(id) {
  const reason = prompt("请输入答案存疑原因：", userStore.answerIssues[id]?.reason || "");
  if (reason === null) return;
  userStore.answerIssues[id] = {
    reason: reason.trim() || "未填写原因",
    createdAt: userStore.answerIssues[id]?.createdAt || new Date().toISOString(),
  };
  saveStore();
  render();
}

function clearAnswerIssue(id) {
  if (!confirm("确认取消这道题的答案存疑标记吗？")) return;
  delete userStore.answerIssues[id];
  saveStore();
  render();
}

function overrideAnswer(id) {
  const question = questionMap.get(id);
  if (!question) return;
  const current = getCurrentAnswer(question);
  const answer = (prompt("请输入本题本地修正答案（A/B/C）：", current) || "").trim().toUpperCase();
  if (!["A", "B", "C"].includes(answer)) {
    alert("答案只能是 A、B 或 C。");
    return;
  }
  const note = prompt("请输入修正备注：", userStore.answerOverrides[id]?.note || "") || "";
  userStore.answerOverrides[id] = {
    answer,
    note: note.trim(),
    updatedAt: new Date().toISOString(),
  };
  saveStore();
  render();
}

function removeAnswerOverride(id) {
  if (!confirm("确认删除本地修正，恢复使用题库原始答案吗？")) return;
  delete userStore.answerOverrides[id];
  saveStore();
  render();
}

function exportStore() {
  const payload = {
    exportedAt: new Date().toISOString(),
    app: "uav-question-practice",
    type: "current-profile",
    profile: currentProfile(),
    store: userStore,
  };
  downloadJson(payload, `无人机题库学习记录_${safeFileName(currentProfileName())}_${dateKey()}.json`);
}

function importStoreFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      const incoming = parsed.store || parsed;
      validateStorePayload(incoming);
      if (!confirm(`确认用导入文件覆盖当前用户“${currentProfileName()}”的已有学习记录吗？`)) return;
      userStore = migrateStore(incoming);
      saveStore();
      alert("学习记录已导入。");
      render();
    } catch (error) {
      alert(`导入失败：${error.message}`);
    }
  };
  reader.readAsText(file, "utf-8");
}

function exportAllStores() {
  const stores = {};
  profileState.profiles.forEach((profile) => {
    stores[profile.id] = loadStore(profile.id);
  });
  downloadJson({
    exportedAt: new Date().toISOString(),
    app: "uav-question-practice",
    type: "all-profiles",
    profiles: profileState,
    stores,
  }, `无人机题库全部用户档案_${dateKey()}.json`);
}

function importAllProfilesFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      validateAllProfilesPayload(parsed);
      if (!confirm("确认导入全部用户档案吗？这会覆盖当前设备上的全部用户档案和学习记录。")) return;
      if (!confirm("再次确认：导入后当前设备原有全部用户数据会被覆盖。")) return;

      const importedProfiles = normalizeImportedProfiles(parsed.profiles);
      const importedStores = parsed.stores || {};
      profileState = importedProfiles;
      saveProfileState();
      profileState.profiles.forEach((profile) => {
        const importedStore = importedStores[profile.id] || defaultStore();
        localStorage.setItem(profileStoreKey(profile.id), JSON.stringify(migrateStore(importedStore)));
      });
      userStore = loadStore(profileState.currentProfileId);
      practiceSession = null;
      examSession = null;
      lastExamResult = null;
      alert("全部用户档案已导入。");
      navigate("home");
      render();
    } catch (error) {
      alert(`导入失败：${error.message}`);
    }
  };
  reader.readAsText(file, "utf-8");
}

function clearLearningStore() {
  if (!confirm(`确认清空当前用户“${currentProfileName()}”的学习记录吗？其他用户不会受影响。`)) return;
  const typed = prompt("请输入“确认清空”以继续：", "");
  if (typed !== "确认清空") {
    alert("输入不匹配，已取消清空。");
    return;
  }
  userStore = defaultStore();
  saveStore();
  practiceSession = null;
  examSession = null;
  lastExamResult = null;
  render();
}

function downloadJson(payload, filename) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function safeFileName(value) {
  return String(value || "默认用户").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
}

function validateStorePayload(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("文件不是有效的学习记录 JSON。");
  }
  const hasKnownField = "records" in value || "mistakes" in value || "exams" in value || "answerIssues" in value || "answerOverrides" in value;
  if (!hasKnownField) throw new Error("文件中没有找到学习记录字段。");
}

function validateAllProfilesPayload(value) {
  if (!value || value.type !== "all-profiles" || !value.profiles || !value.stores) {
    throw new Error("文件不是全部用户档案备份。");
  }
}

function normalizeImportedProfiles(imported) {
  if (!imported || !Array.isArray(imported.profiles) || !imported.profiles.length) {
    throw new Error("用户档案列表为空。");
  }
  const profiles = imported.profiles.map((profile) => ({
    id: String(profile.id || createProfileId()),
    name: String(profile.name || "未命名用户"),
    createdAt: profile.createdAt || new Date().toISOString(),
  }));
  const currentId = profiles.some((profile) => profile.id === imported.currentProfileId)
    ? imported.currentProfileId
    : profiles[0].id;
  return { currentProfileId: currentId, profiles };
}

function recordAnswer(question, selected, correct, mode, sessionId) {
  const id = question.id;
  const now = new Date().toISOString();
  const record = { ...defaultRecord(), ...(userStore.records[id] || {}) };
  if (!record.firstAnswered) record.firstAnswered = now;
  record.attempts += 1;
  if (mode === "exam") {
    record.examAttempts += 1;
    if (correct) record.examCorrect += 1;
  } else {
    record.practiceAttempts += 1;
  }
  record.lastSelected = selected || "";
  record.lastCorrect = Boolean(correct);
  record.lastAnswered = now;
  if (correct) {
    record.correct += 1;
    record.correctStreak += 1;
    record.wrongStreak = 0;
  } else {
    record.wrong += 1;
    record.wrongStreak += 1;
    record.correctStreak = 0;
  }
  record.history = [
    ...(Array.isArray(record.history) ? record.history : []),
    {
      mode: mode || "practice",
      selected: selected || "",
      correctAnswer: getCurrentAnswer(question),
      correct: Boolean(correct),
      time: now,
      sessionId: sessionId || "",
    },
  ].slice(-10);
  userStore.records[id] = record;

  const today = dateKey();
  userStore.daily[today] = (userStore.daily[today] || 0) + 1;

  if (!correct) {
    const mistake = userStore.mistakes[id] || {
      wrongCount: 0,
      correctStreak: 0,
      addedAt: now,
      lastWrongAt: now,
    };
    mistake.wrongCount += 1;
    mistake.correctStreak = 0;
    mistake.lastWrongAt = now;
    mistake.lastSelected = selected || "";
    userStore.mistakes[id] = mistake;
  } else if (userStore.mistakes[id]) {
    userStore.mistakes[id].correctStreak = record.correctStreak;
  }
}

function removeMistake(id) {
  const mistake = userStore.mistakes[id];
  if (!mistake) return;
  if ((mistake.correctStreak || 0) < 2) {
    const ok = confirm("这道题还没有连续答对 2 次，仍要移出错题集吗？");
    if (!ok) return;
  }
  delete userStore.mistakes[id];
  saveStore();
  render();
}

function clearMistakes() {
  if (!confirm("确认清空全部错题吗？")) return;
  if (!confirm("清空后无法恢复，再次确认。")) return;
  userStore.mistakes = {};
  saveStore();
  render();
}

function getRecord(id) {
  return userStore.records[id] || defaultRecord();
}

function getAccuracy(record) {
  return record.attempts ? Math.round((record.correct / record.attempts) * 100) : 0;
}

function getQuestionState(question) {
  const id = question.id;
  const record = getRecord(id);
  const accuracy = getAccuracy(record);
  const hasMistake = Boolean(userStore.mistakes[id]) || (record.wrong > 0 && record.correctStreak < 2);
  const weak = record.attempts > 0 && accuracy < 70;
  const mastered = record.attempts >= 2 && record.correctStreak >= 2 && accuracy >= 80;
  let status = "done";
  if (record.attempts === 0) status = "unattempted";
  else if (mastered) status = "mastered";
  else if (weak || hasMistake) status = "weak";
  return {
    id,
    record,
    accuracy,
    status,
    mastered,
    weak,
    hasMistake,
    examSeen: record.examAttempts > 0,
    issue: Boolean(userStore.answerIssues[id]),
    override: Boolean(userStore.answerOverrides[id]),
  };
}

function filterQuestionIds(filter) {
  return questions.filter((question) => {
    const state = getQuestionState(question);
    if (filter === "unattempted") return state.record.attempts === 0;
    if (filter === "done") return state.record.attempts > 0;
    if (filter === "mastered") return state.mastered;
    if (filter === "weak") return state.weak;
    if (filter === "mistakes") return state.hasMistake;
    if (filter === "exam-seen") return state.examSeen;
    if (filter === "exam-unseen") return !state.examSeen;
    if (filter === "issues") return state.issue;
    return true;
  }).map((question) => question.id);
}

function getProgressStats() {
  const states = questions.map(getQuestionState);
  const done = states.filter((state) => state.record.attempts > 0).length;
  const mastered = states.filter((state) => state.mastered).length;
  const weak = states.filter((state) => state.weak).length;
  const mistakes = states.filter((state) => state.hasMistake).length;
  const examSeen = states.filter((state) => state.examSeen).length;
  const latestExam = userStore.exams && userStore.exams.length ? userStore.exams[userStore.exams.length - 1] : null;
  return {
    total: questions.length,
    done,
    unattempted: Math.max(questions.length - done, 0),
    coverage: questions.length ? roundPercent(done, questions.length) : 0,
    mastered,
    weak,
    mistakes,
    examSeen,
    examUnseen: Math.max(questions.length - examSeen, 0),
    latestExam,
    issueCount: Object.keys(userStore.answerIssues || {}).length,
    overrideCount: Object.keys(userStore.answerOverrides || {}).length,
  };
}

function getStats() {
  const records = Object.values(userStore.records || {});
  const totalAttempts = records.reduce((sum, record) => sum + (record.attempts || 0), 0);
  const totalCorrect = records.reduce((sum, record) => sum + (record.correct || 0), 0);
  const practiced = Object.values(userStore.records || {}).filter((record) => record.attempts > 0).length;
  const latestExam = userStore.exams && userStore.exams.length ? userStore.exams[userStore.exams.length - 1] : null;
  return {
    totalAttempts,
    accuracy: totalAttempts ? Math.round((totalCorrect / totalAttempts) * 100) : 0,
    practiced,
    unpracticed: Math.max(questions.length - practiced, 0),
    mistakeCount: Object.keys(userStore.mistakes || {}).length,
    latestExam,
    today: userStore.daily[dateKey()] || 0,
  };
}

function statCard(label, value) {
  return `<article class="stat-card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(String(value))}</strong></article>`;
}

function roundPercent(value, total) {
  return total ? Math.round((value / total) * 1000) / 10 : 0;
}

function shuffle(values) {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swapIndex]] = [copy[swapIndex], copy[index]];
  }
  return copy;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function dateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}
