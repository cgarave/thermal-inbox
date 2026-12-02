const COLUMNS = 32;

const pageTitleEl = document.getElementById('page-title');
const queuePillEl = document.getElementById('queue-pill');
const queueTextEl = document.getElementById('queue-text');
const statusPillEl = document.getElementById('printer-status');
const statusTextEl = document.getElementById('status-text');
const formEl = document.getElementById('receipt-form');
const messageInputEl = document.getElementById('message-input');
const nameInputEl = document.getElementById('name-input');
const charCountEl = document.getElementById('char-count');
const nameCountEl = document.getElementById('name-count');
const submitBtnEl = document.getElementById('submit-btn');
const feedbackEl = document.getElementById('feedback');
const previewEl = document.getElementById('receipt-preview');
const paperEl = document.getElementById('receipt-paper');

const state = {
  recipientName: 'Rav',
  maxMessageLength: 500,
  maxNameLength: 40,
  printerOnline: false,
  printerPaused: false,
  queueCount: 0,
  activePollTimer: null,
};

function renderQueuePill() {
  if (!queuePillEl || !queueTextEl) return;
  const count = Math.max(0, Number(state.queueCount) || 0);
  queuePillEl.classList.toggle('queue-active', count > 0);
  queuePillEl.classList.toggle('queue-empty', count === 0);
  queueTextEl.textContent = `Queue: ${count}`;
}

function sanitizeForThermal(input, allowNewlines = true) {
  const normalized = input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ');

  let out = '';
  for (const ch of normalized) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\n' && allowNewlines) {
      out += '\n';
    } else if (code >= 0x20 && code <= 0x7e) {
      out += ch;
    } else if (code === 0x09) {
      out += ' ';
    } else if (code > 0x7e) {
      out += '?';
    }
  }
  return out;
}

function wrapText(text, columns = COLUMNS) {
  const paragraphs = text.split('\n');
  const lines = [];

  for (const para of paragraphs) {
    const trimmedRight = para.replace(/\s+$/g, '');
    if (trimmedRight.length === 0) {
      lines.push('');
      continue;
    }

    const words = trimmedRight.trim().split(/\s+/);
    let current = '';

    for (const word of words) {
      if (word.length > columns) {
        if (current) {
          lines.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += columns) {
          const chunk = word.slice(i, i + columns);
          if (chunk.length === columns) {
            lines.push(chunk);
          } else {
            current = chunk;
          }
        }
        continue;
      }

      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= columns) {
        current += ' ' + word;
      } else {
        lines.push(current);
        current = word;
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

function centerLine(text, columns = COLUMNS) {
  const clean = text.slice(0, columns);
  const pad = Math.max(0, Math.floor((columns - clean.length) / 2));
  return ' '.repeat(pad) + clean;
}

function formatNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderPreview() {
  const divider = '-'.repeat(COLUMNS);
  const safeRecipient = sanitizeForThermal(state.recipientName, false).trim() || 'Inbox';
  const rawName = nameInputEl.value.trim();
  const safeName = sanitizeForThermal(rawName, false).trim() || 'Anonymous';
  const rawMessage = messageInputEl.value;
  const safeMessage =
    sanitizeForThermal(rawMessage, true).trim() || 'Your message will appear here...';

  const lines = [
    divider,
    centerLine('ANONYMOUS NOTE'),
    divider,
    ...wrapText(`From: ${safeName}`),
    ...wrapText(`To: ${safeRecipient}`),
    `Sent: ${formatNow()}`.slice(0, COLUMNS),
    divider,
    ...wrapText(safeMessage),
    divider,
    centerLine('#preview'),
    divider,
  ];

  previewEl.textContent = lines.join('\n');
  charCountEl.textContent = `${messageInputEl.value.length} / ${state.maxMessageLength}`;
  nameCountEl.textContent = `${nameInputEl.value.length} / ${state.maxNameLength}`;
}

function renderPrinterStatus() {
  statusPillEl.classList.remove('status-online', 'status-paused', 'status-offline');
  if (state.printerOnline && state.printerPaused) {
    statusPillEl.classList.add('status-paused');
    statusTextEl.textContent = 'Printer paused — messages will queue';
  } else if (state.printerOnline) {
    statusPillEl.classList.add('status-online');
    statusTextEl.textContent = 'Printer online — prints immediately';
  } else {
    statusPillEl.classList.add('status-offline');
    statusTextEl.textContent = 'Printer offline — messages will queue';
  }
}

function showFeedback(kind, text) {
  feedbackEl.className = `feedback feedback-${kind}`;
  feedbackEl.textContent = text;
}

async function fetchConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok || !data) {
      statusPillEl.classList.remove('status-online', 'status-paused', 'status-offline');
      statusPillEl.classList.add('status-offline');
      statusTextEl.textContent = data?.error || `Server error (${res.status})`;
      return;
    }

    state.recipientName = data.recipientName || 'Rav';
    state.maxMessageLength = data.maxMessageLength || 500;
    state.maxNameLength = data.maxNameLength || 40;
    state.printerOnline = Boolean(data.printerOnline);
    state.printerPaused = Boolean(data.printerPaused);
    state.queueCount = typeof data.queueCount === 'number' ? data.queueCount : 0;

    pageTitleEl.textContent = `Send an anonymous note to ${state.recipientName}`;
    document.title = `Note to ${state.recipientName} • Thermal Inbox`;
    messageInputEl.maxLength = state.maxMessageLength;
    nameInputEl.maxLength = state.maxNameLength;
    renderQueuePill();
    renderPrinterStatus();
    renderPreview();
  } catch {
    statusPillEl.classList.remove('status-online', 'status-paused', 'status-offline');
    statusPillEl.classList.add('status-offline');
    statusTextEl.textContent = 'Cannot reach server';
  }
}

function pollMessageStatus(id) {
  if (state.activePollTimer) {
    clearInterval(state.activePollTimer);
    state.activePollTimer = null;
  }

  let attempts = 0;
  const maxAttempts = 12; // ~18 seconds

  state.activePollTimer = setInterval(async () => {
    attempts += 1;
    try {
      const res = await fetch(`/api/messages/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data.status === 'printed') {
          clearInterval(state.activePollTimer);
          state.activePollTimer = null;
          state.queueCount = Math.max(0, state.queueCount - 1);
          renderQueuePill();
          void fetchConfig();
          paperEl.classList.remove('feeding');
          void paperEl.offsetWidth;
          paperEl.classList.add('feeding');
          showFeedback(
            'printed',
            `Printed on ${state.recipientName}'s thermal printer!`,
          );
          return;
        }
      }
    } catch {
      // Ignore transient poll errors
    }

    if (attempts >= maxAttempts) {
      clearInterval(state.activePollTimer);
      state.activePollTimer = null;
      showFeedback(
        'queued',
        `Queued (#${id.slice(0, 8)}) — it will print automatically once the printer is ready.`,
      );
    }
  }, 1500);
}

formEl.addEventListener('submit', async (event) => {
  event.preventDefault();

  const message = messageInputEl.value.trim();
  const name = nameInputEl.value.trim();

  if (!message) {
    showFeedback('error', 'Please write a message before printing.');
    messageInputEl.focus();
    return;
  }

  submitBtnEl.disabled = true;
  submitBtnEl.querySelector('.btn-label').textContent = 'Sending...';

  try {
    const res = await fetch('/api/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, name: name || undefined }),
    });

    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok || !data) {
      showFeedback('error', data?.error || `Server error (${res.status}) — check Vercel logs & env vars.`);
      return;
    }

    messageInputEl.value = '';
    nameInputEl.value = '';
    state.queueCount += 1;
    renderQueuePill();
    renderPreview();

    if (state.printerOnline && !state.printerPaused) {
      showFeedback('queued', `Queued (#${data.id.slice(0, 8)}) — sending to thermal printer...`);
    } else {
      showFeedback(
        'queued',
        `Queued (#${data.id.slice(0, 8)}) — saved and waiting for the printer to come online.`,
      );
    }

    pollMessageStatus(data.id);
  } catch {
    showFeedback('error', 'Network error — please try again.');
  } finally {
    submitBtnEl.disabled = false;
    submitBtnEl.querySelector('.btn-label').textContent = 'Send Message';
  }
});

messageInputEl.addEventListener('input', renderPreview);
nameInputEl.addEventListener('input', renderPreview);

fetchConfig();
setInterval(fetchConfig, 15000);
renderPreview();
