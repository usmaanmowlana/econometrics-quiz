/* ============================================================
   ECONOMETRICS MCQ TEST — script.js
   ============================================================

   Architecture overview:
   ─ CONFIG         : hard-coded constants (timer length, etc.)
   ─ state          : single source of truth for the running test
   ─ init()         : entry point — fetch JSON, hydrate state, show screen
   ─ prepareQ()     : shuffle questions + options, map correct-answer index
   ─ renderQuestion : paint DOM for current question
   ─ Timer module   : start / stop / display / auto-submit
   ─ LocalStorage   : save on every answer, restore on refresh
   ─ Results        : calculate score, build review DOM
   ─ Anti-cheat     : disable right-click, copy, common devtools shortcuts
   ============================================================ */

'use strict';

/* ============================================================
   CONFIGURATION
   ============================================================ */
const CONFIG = {
  totalTime:        15 * 60,   // seconds — 15 minutes for 25 questions
  warningTime:      60,        // seconds remaining when timer turns red
  storageKey:       'econ_quiz_v1',
  questionsPerRound: 25,       // how many to pick from the full bank each time
};

/* ============================================================
   STATE
   shape:
   {
     questions    : PreparedQuestion[]  — shuffled, with correctIndex
     currentIndex : number
     userAnswers  : (number|null)[]     — index of chosen option per question
     timeLeft     : number              — seconds remaining
     started      : boolean
     completed    : boolean
   }
   ============================================================ */
let state = null;
let timerInterval = null;

/* ============================================================
   DOM REFERENCES
   ============================================================ */
const $ = id => document.getElementById(id);

const dom = {
  loadingScreen:  $('loading-screen'),
  confirmModal:   $('confirm-modal'),
  // Welcome
  welcomeScreen:  $('welcome-screen'),
  startBtn:       $('start-btn'),
  // Quiz
  quizScreen:     $('quiz-screen'),
  questionCounter:$('question-counter'),
  timer:          $('timer'),
  timerDisplay:   $('timer-display'),
  progressFill:   $('progress-fill'),
  progressWrap:   document.querySelector('.progress-bar-wrap'),
  questionNumber: $('question-number'),
  questionText:   $('question-text'),
  optionsContainer:$('options-container'),
  earlySubmitBtn: $('early-submit-btn'),
  nextBtn:        $('next-btn'),
  // Results
  resultsScreen:  $('results-screen'),
  scoreRingFill:  $('score-ring-fill'),
  scoreFraction:  $('score-fraction'),
  scorePct:       $('score-pct'),
  resultGrade:    $('result-grade'),
  resultMessage:  $('result-message'),
  statCorrect:    $('stat-correct'),
  statWrong:      $('stat-wrong'),
  statSkipped:    $('stat-skipped'),
  reviewContainer:$('review-container'),
  restartBtn:     $('restart-btn'),
  // Modal
  modalBody:      $('modal-body'),
  modalCancelBtn: $('modal-cancel-btn'),
  modalConfirmBtn:$('modal-confirm-btn'),
};

/* ============================================================
   UTILITY — SHUFFLE (Fisher-Yates)
   ============================================================ */
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ============================================================
   UTILITY — STRIP CITATION MARKERS FROM EXPLANATIONS
   e.g. "[cite_start]" and "[cite: 1, 2]" artefacts from the source.
   ============================================================ */
function cleanText(text) {
  return text
    .replace(/\[cite_start\]/g, '')
    .replace(/\[cite:\s*[\d,\s]+\]/g, '')
    .trim();
}

/* ============================================================
   UTILITY — FORMAT SECONDS → "MM:SS"
   ============================================================ */
function formatTime(secs) {
  const m = Math.floor(secs / 60).toString().padStart(2, '0');
  const s = (secs % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

/* ============================================================
   PREPARE QUESTIONS
   Shuffles the question order and, for each question,
   shuffles its answer options while tracking the correct index.
   Returns an array of PreparedQuestion objects:
   {
     id           : number      (original id)
     question     : string
     options      : string[]    (shuffled option texts, A–D order dropped)
     correctIndex : number      (index in shuffled options that is correct)
     explanation  : string      (cleaned)
     userAnswer   : number|null (filled in during the test)
   }
   ============================================================ */
function prepareQuestions(rawQuestions) {
  // Shuffle the full bank then take the first N for this round
  const shuffledQuestions = shuffle(rawQuestions).slice(0, CONFIG.questionsPerRound);

  return shuffledQuestions.map(q => {
    // Build [ [originalKey, text], ... ]  e.g. [["A","Economics..."], ...]
    const entries = Object.entries(q.options);       // [["A","..."], ["B","..."], ...]
    const shuffledEntries = shuffle(entries);         // randomise option order

    // Find which position in the shuffled array holds the correct answer
    const correctIndex = shuffledEntries.findIndex(
      ([key]) => key === q.correctAnswer
    );

    return {
      id:           q.id,
      question:     q.question,
      options:      shuffledEntries.map(([, text]) => text),   // just the texts
      correctIndex,
      explanation:  cleanText(q.explanation),
      userAnswer:   null,
    };
  });
}

/* ============================================================
   LOCAL STORAGE — PERSIST & RESTORE STATE
   ============================================================ */
function saveState() {
  // Omit the timerInterval (not serialisable); everything else is plain data.
  const toSave = {
    questions:    state.questions,
    currentIndex: state.currentIndex,
    userAnswers:  state.userAnswers,
    timeLeft:     state.timeLeft,
    started:      state.started,
    completed:    state.completed,
  };
  try {
    localStorage.setItem(CONFIG.storageKey, JSON.stringify(toSave));
  } catch (e) {
    // Storage quota exceeded — continue silently
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(CONFIG.storageKey);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function clearState() {
  localStorage.removeItem(CONFIG.storageKey);
}

/* ============================================================
   SCREEN MANAGEMENT
   ============================================================ */
function showScreen(name) {
  // 'name' is one of: 'welcome' | 'quiz' | 'results'
  dom.welcomeScreen.classList.toggle('hidden', name !== 'welcome');
  dom.quizScreen.classList.toggle('hidden',   name !== 'quiz');
  dom.resultsScreen.classList.toggle('hidden',name !== 'results');
}

/* ============================================================
   TIMER
   ============================================================ */
function startTimer() {
  updateTimerDisplay();
  timerInterval = setInterval(() => {
    state.timeLeft -= 1;
    saveState();
    updateTimerDisplay();

    if (state.timeLeft <= 0) {
      clearInterval(timerInterval);
      finaliseTest(true /* timeUp */);
    }
  }, 1000);
}

function stopTimer() {
  clearInterval(timerInterval);
  timerInterval = null;
}

function updateTimerDisplay() {
  dom.timerDisplay.textContent = formatTime(state.timeLeft);
  const isWarning = state.timeLeft <= CONFIG.warningTime;
  dom.timer.classList.toggle('warning', isWarning);
  dom.progressWrap.setAttribute('aria-valuenow',
    Math.round(((CONFIG.totalTime - state.timeLeft) / CONFIG.totalTime) * 100)
  );
}

/* ============================================================
   RENDER — SINGLE QUESTION
   ============================================================ */
function renderQuestion() {
  const q   = state.questions[state.currentIndex];
  const num = state.currentIndex + 1;
  const tot = state.questions.length;

  // Header + progress
  dom.questionCounter.textContent = `Question ${num} of ${tot}`;
  dom.progressFill.style.width    = `${((num - 1) / tot) * 100}%`;
  dom.questionNumber.textContent  = `Q${num}`;
  dom.questionText.textContent    = q.question;

  // Footer buttons
  const isLast = state.currentIndex === tot - 1;
  dom.nextBtn.textContent = isLast ? 'Submit Test' : 'Next Question';
  dom.nextBtn.disabled    = (q.userAnswer === null);   // disabled until answered

  // Build option buttons
  dom.optionsContainer.innerHTML = '';
  const letters = ['A', 'B', 'C', 'D'];

  q.options.forEach((text, idx) => {
    const btn = document.createElement('button');
    btn.className   = 'option-btn';
    btn.type        = 'button';
    btn.role        = 'radio';
    btn.setAttribute('aria-checked', q.userAnswer === idx ? 'true' : 'false');
    btn.dataset.idx = idx;

    // Letter badge
    const letter       = document.createElement('span');
    letter.className   = 'option-letter';
    letter.textContent = letters[idx];

    // Text span
    const label       = document.createElement('span');
    label.className   = 'option-text';
    label.textContent = text;

    btn.appendChild(letter);
    btn.appendChild(label);

    // If the question was already answered (e.g. restored from storage),
    // show the locked state immediately.
    if (q.userAnswer !== null) {
      btn.disabled = true;
      if (idx === q.userAnswer) btn.classList.add('selected');
    }

    btn.addEventListener('click', () => selectOption(idx));
    dom.optionsContainer.appendChild(btn);
  });
}

/* ============================================================
   SELECT OPTION
   ============================================================ */
function selectOption(chosenIdx) {
  const q = state.questions[state.currentIndex];

  // Ignore clicks after an answer is already locked in
  if (q.userAnswer !== null) return;

  // Record the answer
  q.userAnswer = chosenIdx;
  state.userAnswers[state.currentIndex] = chosenIdx;
  saveState();

  // Lock all options and highlight only the selected one — no correct/wrong revealed yet
  const buttons = dom.optionsContainer.querySelectorAll('.option-btn');
  buttons.forEach((btn, idx) => {
    btn.disabled = true;
    if (idx === chosenIdx) btn.classList.add('selected');
  });

  // Enable the Next / Submit button
  dom.nextBtn.disabled = false;
}

/* ============================================================
   ADVANCE TO NEXT QUESTION (or submit)
   ============================================================ */
function advanceQuestion() {
  const isLast = state.currentIndex === state.questions.length - 1;

  if (isLast) {
    // Last question — treat "Next" as a submit trigger
    openConfirmModal(false);
    return;
  }

  state.currentIndex += 1;
  saveState();
  renderQuestion();
}

/* ============================================================
   CONFIRMATION MODAL
   ============================================================ */
function openConfirmModal(isTimeUp) {
  if (isTimeUp) {
    dom.modalBody.textContent = 'Time is up! Your test will now be submitted.';
    dom.modalCancelBtn.classList.add('hidden');
  } else {
    const answered = state.userAnswers.filter(a => a !== null).length;
    const total    = state.questions.length;
    dom.modalBody.textContent =
      `You have answered ${answered} of ${total} questions. ` +
      `Are you sure you want to submit?`;
    dom.modalCancelBtn.classList.remove('hidden');
  }
  dom.confirmModal.classList.remove('hidden');
}

function closeConfirmModal() {
  dom.confirmModal.classList.add('hidden');
}

/* ============================================================
   FINALISE TEST (called by timer, last-question submit, early submit)
   ============================================================ */
function finaliseTest(timeUp = false) {
  stopTimer();
  state.completed = true;
  saveState();
  closeConfirmModal();
  showResults();
}

/* ============================================================
   SHOW RESULTS SCREEN
   ============================================================ */
function showResults() {
  showScreen('results');

  const questions = state.questions;
  let correct = 0;
  let wrong   = 0;
  let skipped = 0;

  questions.forEach(q => {
    if (q.userAnswer === null)              skipped++;
    else if (q.userAnswer === q.correctIndex) correct++;
    else                                    wrong++;
  });

  const total   = questions.length;
  const pct     = Math.round((correct / total) * 100);

  // Score ring animation
  const circumference = 314; // 2π × r(50) ≈ 314
  const offset        = circumference - (pct / 100) * circumference;
  // Delay slightly so the CSS transition is visible after screen renders
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      dom.scoreRingFill.style.strokeDashoffset = offset;
      if (pct >= 70)      dom.scoreRingFill.classList.add('grade-high');
      else if (pct >= 50) dom.scoreRingFill.classList.add('grade-mid');
      else                dom.scoreRingFill.classList.add('grade-low');
    });
  });

  dom.scoreFraction.textContent = `${correct}/${total}`;
  dom.scorePct.textContent      = `${pct}%`;
  dom.statCorrect.textContent   = correct;
  dom.statWrong.textContent     = wrong;
  dom.statSkipped.textContent   = skipped;

  // Grade + message
  let grade, message;
  if (pct >= 80) {
    grade   = 'Distinction';
    message = 'Outstanding performance — excellent command of Econometrics!';
  } else if (pct >= 70) {
    grade   = 'Merit';
    message = 'Great work! You have a solid understanding of the material.';
  } else if (pct >= 50) {
    grade   = 'Pass';
    message = 'You passed, but there is room to strengthen your knowledge.';
  } else {
    grade   = 'Below Pass';
    message = 'Keep studying — revisit the topics you found difficult.';
  }
  dom.resultGrade.textContent   = grade;
  dom.resultMessage.textContent = message;

  // Build review
  buildReview(questions);
}

/* ============================================================
   BUILD ANSWER REVIEW
   ============================================================ */
function buildReview(questions) {
  dom.reviewContainer.innerHTML = '';
  const letters = ['A', 'B', 'C', 'D'];

  questions.forEach((q, qi) => {
    const isCorrect = q.userAnswer === q.correctIndex;
    const isSkipped = q.userAnswer === null;
    const statusClass = isSkipped ? 'skipped' : isCorrect ? 'correct' : 'wrong';
    const statusSymbol = isSkipped ? '—' : isCorrect ? '✓' : '✕';

    const item = document.createElement('div');
    item.className = `review-item review-${statusClass}`;

    // Header row: status icon + question label + text
    const header = document.createElement('div');
    header.className = 'review-item-header';

    const icon = document.createElement('div');
    icon.className = `review-status-icon ${statusClass}`;
    icon.textContent = statusSymbol;

    const qInfo = document.createElement('div');
    qInfo.innerHTML = `
      <div class="review-q-label">Question ${qi + 1}</div>
      <div class="review-q-text">${q.question}</div>
    `;

    header.appendChild(icon);
    header.appendChild(qInfo);
    item.appendChild(header);

    // Options list
    const optList = document.createElement('div');
    optList.className = 'review-options';

    q.options.forEach((text, oi) => {
      const optRow = document.createElement('div');
      optRow.className = 'review-option';

      let stateClass = 'rev-idle';
      if (oi === q.correctIndex) {
        stateClass = 'rev-correct';
      } else if (oi === q.userAnswer && !isCorrect) {
        stateClass = 'rev-wrong';
      }
      optRow.classList.add(stateClass);

      optRow.innerHTML = `
        <span class="review-option-letter">${letters[oi]}</span>
        <span>${text}</span>
      `;
      optList.appendChild(optRow);
    });
    item.appendChild(optList);

    // Explanation
    if (q.explanation) {
      const exp = document.createElement('div');
      exp.className = 'review-explanation';
      exp.innerHTML = `<strong>Explanation</strong>${q.explanation}`;
      item.appendChild(exp);
    }

    dom.reviewContainer.appendChild(item);
  });
}

/* ============================================================
   START TEST
   ============================================================ */
function startTest(rawQuestions) {
  clearState();

  state = {
    questions:    prepareQuestions(rawQuestions),
    currentIndex: 0,
    userAnswers:  new Array(CONFIG.questionsPerRound).fill(null),
    timeLeft:     CONFIG.totalTime,
    started:      true,
    completed:    false,
  };

  saveState();
  showScreen('quiz');
  renderQuestion();
  startTimer();
}

/* ============================================================
   RESTART TEST (from results screen)
   ============================================================ */
function restartTest(rawQuestions) {
  clearState();
  dom.scoreRingFill.classList.remove('grade-high', 'grade-mid', 'grade-low');
  dom.scoreRingFill.style.strokeDashoffset = '314';
  startTest(rawQuestions);
}

/* ============================================================
   ANTI-CHEAT MEASURES
   ============================================================ */
function applyAntiCheat() {
  // Disable right-click context menu
  document.addEventListener('contextmenu', e => e.preventDefault());

  // Disable text copy  (Ctrl+C / Cmd+C)
  document.addEventListener('copy', e => e.preventDefault());

  // Disable common devtools shortcuts and print
  document.addEventListener('keydown', e => {
    const blocked = [
      e.key === 'F12',
      e.ctrlKey && e.shiftKey && ['I','J','C'].includes(e.key.toUpperCase()),
      e.ctrlKey && e.key.toUpperCase() === 'U',   // view-source
      e.ctrlKey && e.key.toUpperCase() === 'P',   // print
      e.ctrlKey && e.key.toUpperCase() === 'S',   // save-as
    ];
    if (blocked.some(Boolean)) e.preventDefault();
  });

  // Warn before page unload while test is active
  window.addEventListener('beforeunload', e => {
    if (state && state.started && !state.completed) {
      e.preventDefault();
      // Modern browsers show a generic message; custom text is no longer shown.
      e.returnValue = '';
    }
  });
}

/* ============================================================
   INIT — entry point
   ============================================================ */
async function init() {
  applyAntiCheat();

  let rawQuestions;

  try {
    const res  = await fetch('./question_bank.json');
    const data = await res.json();
    rawQuestions = data.questionBank;
  } catch (err) {
    dom.loadingScreen.innerHTML = `
      <div class="loader-card">
        <p style="color:#ef4444;font-weight:600;">
          Failed to load questions.<br>
          Please ensure question_bank.json is present and try again.
        </p>
      </div>`;
    return;
  }

  // ── Event Listeners (always attached before any early return) ──

  dom.startBtn.addEventListener('click', () => startTest(rawQuestions));

  // Next / Submit button
  dom.nextBtn.addEventListener('click', () => {
    const isLast = state.currentIndex === state.questions.length - 1;
    if (isLast) {
      openConfirmModal(false);
    } else {
      advanceQuestion();
    }
  });

  // "Submit Early" link-style button
  dom.earlySubmitBtn.addEventListener('click', () => {
    openConfirmModal(false);
  });

  // Modal — cancel
  dom.modalCancelBtn.addEventListener('click', closeConfirmModal);

  // Modal — confirm submit
  dom.modalConfirmBtn.addEventListener('click', () => finaliseTest(false));

  // Restart button on results screen
  dom.restartBtn.addEventListener('click', () => restartTest(rawQuestions));

  // Check for an in-progress session in localStorage
  const saved = loadState();
  if (saved && saved.started && !saved.completed) {
    // Restore from storage
    state = saved;
    dom.loadingScreen.classList.add('hidden');
    showScreen('quiz');
    renderQuestion();
    startTimer();
    return;
  }

  // Fresh start — show welcome screen
  dom.loadingScreen.classList.add('hidden');
  showScreen('welcome');
}

/* ============================================================
   BOOT
   ============================================================ */
document.addEventListener('DOMContentLoaded', init);