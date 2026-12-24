const byId = (id) => document.getElementById(id);
const form = byId('question-form');
const question = byId('question');
const imageInput = byId('image-input');
const submitButton = byId('submit-question');
const cancelButton = byId('cancel-run');
const status = byId('status');
const answer = byId('answer');
const trace = byId('trace');
const notePanel = byId('note-review');
const traceRows = new Map();
const sourceUrls = new Set();
let csrfToken = '';
let providerConfigured = false;
let busy = false;
let imageLoading = false;
let imagePayload;
let previewUrl;
let pending;
let runId;
let streamController;
let cancelRequested = false;
let rateLimited = false;
let savedReceipt;
let uncertainSave = false;
let executionCount = 0;

function setStatus(message, kind = '') {
  status.textContent = message;
  status.className = `status ${kind}`;
}

function updateControls() {
  const locked = busy || !!pending;
  submitButton.disabled = locked || imageLoading || !providerConfigured;
  question.disabled = locked;
  imageInput.disabled = locked || imageLoading;
  byId('remove-image').disabled = locked || imageLoading;
  for (const button of document.querySelectorAll('.example-button')) button.disabled = locked;
  byId('confirm-note').disabled = busy || !pending;
  byId('cancel-note').disabled = busy || !pending;
  cancelButton.hidden = !busy;
  cancelButton.disabled = cancelRequested;
  cancelButton.textContent = cancelRequested ? 'Cancelling…' : 'Cancel request';
  submitButton.textContent = busy && !pending ? 'Working…' : 'Ask assistant ↗';
  document.body.classList.toggle('is-working', busy);
}

function safeLink(url, label) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    const link = document.createElement('a');
    link.href = parsed.href;
    link.textContent = label;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    return link;
  } catch { return null; }
}

function format(value) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function appendAnswerText(element, text) {
  const inline = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^\s)]+)\)/g;
  let offset = 0;
  for (const match of text.matchAll(inline)) {
    element.append(text.slice(offset, match.index));
    const [literal, code, bold, label, url] = match;
    if (label !== undefined) {
      element.append(safeLink(url, label) ?? literal);
    } else {
      const span = document.createElement(code !== undefined ? 'code' : 'strong');
      span.textContent = code ?? bold;
      element.append(span);
    }
    offset = match.index + literal.length;
  }
  element.append(text.slice(offset));
}

function renderAnswer(text) {
  answer.replaceChildren();
  let paragraph;
  let list;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const heading = /^\s{0,3}#{1,6}\s+(.+)$/.exec(line);
    const item = /^\s{0,3}([-+*]|\d+\.)\s+(.+)$/.exec(line);
    const fence = /^\s{0,3}```/.test(line);
    if (heading || item || !line.trim() || fence) paragraph = undefined;
    if (!item) list = undefined;

    if (fence) {
      const code = document.createElement('pre');
      const content = [];
      while (++index < lines.length && !/^\s{0,3}```\s*$/.test(lines[index])) content.push(lines[index]);
      code.textContent = content.join('\n');
      answer.append(code);
    } else if (heading) {
      const title = document.createElement('h3');
      appendAnswerText(title, heading[1]);
      answer.append(title);
    } else if (item) {
      const tag = /\d/.test(item[1]) ? 'ol' : 'ul';
      if (list?.localName !== tag) {
        list = document.createElement(tag);
        if (tag === 'ol') list.start = Number.parseInt(item[1], 10);
        answer.append(list);
      }
      const entry = document.createElement('li');
      appendAnswerText(entry, item[2]);
      list.append(entry);
    } else if (line.trim()) {
      if (paragraph) paragraph.append('\n');
      else {
        paragraph = document.createElement('p');
        answer.append(paragraph);
      }
      appendAnswerText(paragraph, line);
    }
  }
}

function addTraceNotice(message, kind = '') {
  byId('trace-placeholder').hidden = true;
  const item = document.createElement('li');
  item.className = `trace-notice ${kind}`;
  item.textContent = message;
  trace.append(item);
}

function makeTraceRow(event) {
  byId('trace-placeholder').hidden = true;
  const item = document.createElement('li');
  item.className = 'tool-card';
  const heading = document.createElement('div');
  heading.className = 'tool-heading';
  const name = document.createElement('strong');
  name.textContent = event.tool || 'Tool operation';
  const badge = document.createElement('span');
  badge.className = 'tool-badge';
  badge.textContent = 'Running';
  heading.append(name, badge);
  const inputLabel = document.createElement('p');
  inputLabel.className = 'trace-label';
  inputLabel.textContent = 'Inputs';
  const input = document.createElement('pre');
  input.textContent = format(event.inputs ?? {});
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = 'Result';
  const output = document.createElement('pre');
  output.textContent = 'Waiting for the tool result…';
  details.append(summary, output);
  item.append(heading, inputLabel, input, details);
  trace.append(item);
  const row = { item, badge, output, details };
  traceRows.set(event.callId, row);
  return row;
}

function addSources(papers) {
  if (!Array.isArray(papers)) return;
  for (const paper of papers) {
    if (!paper || typeof paper.url !== 'string' || sourceUrls.has(paper.url)) continue;
    const link = safeLink(paper.url, String(paper.title || paper.url));
    if (!link) continue;
    sourceUrls.add(paper.url);
    const card = document.createElement('article');
    card.className = 'source-card';
    const heading = document.createElement('h3');
    heading.append(link);
    const metadata = document.createElement('p');
    metadata.className = 'source-meta';
    metadata.textContent = [Array.isArray(paper.authors) ? paper.authors.join(', ') : '', paper.published ? String(paper.published).slice(0, 10) : ''].filter(Boolean).join(' · ');
    card.append(heading, metadata);
    if (typeof paper.abstract === 'string') {
      const detail = document.createElement('details');
      const label = document.createElement('summary');
      label.textContent = 'Read retrieved abstract';
      const abstract = document.createElement('p');
      abstract.textContent = paper.abstract;
      detail.append(label, abstract);
      card.append(detail);
    }
    byId('sources').append(card);
  }
  byId('sources-panel').hidden = sourceUrls.size === 0;
}

function showReceipt(output) {
  if (!output?.saved || !output.note?.id) return;
  savedReceipt = output.note;
  uncertainSave = false;
  byId('save-receipt').hidden = false;
  byId('receipt-details').textContent = `${output.created === false ? 'Existing record confirmed' : 'Saved'}: ${output.note.title}\nRecord ID: ${output.note.id}`;
}

function showProposal(result) {
  pending = { proposalId: result.proposalId, note: structuredClone(result.note) };
  byId('note-title').textContent = pending.note.title;
  byId('note-body').textContent = pending.note.body;
  byId('note-sources').replaceChildren();
  for (const url of pending.note.sourceUrls || []) {
    const item = document.createElement('li');
    const link = safeLink(url, url);
    if (link) item.append(link); else item.textContent = String(url);
    byId('note-sources').append(item);
  }
  notePanel.hidden = false;
  setStatus('Review the proposed note. Confirming saves this exact content; cancelling does not save it.');
}

function rateLimitMessage() {
  return `${savedReceipt ? 'Your note was saved; the follow-up response hit a rate limit. ' : 'The provider rate limit was reached. '}Wait for your quota to reset before starting another request. Nothing is retried automatically.`;
}

function handleEvent(event) {
  if (event.event === 'run_started') runId = event.runId;
  if (event.event === 'model_start') setStatus(pending ? 'Continuing after your decision…' : 'The assistant is working…');
  if (event.event === 'tool_start') {
    makeTraceRow(event);
    executionCount += 1;
    byId('execution-count').textContent = `${executionCount} tool${executionCount === 1 ? '' : 's'}`;
    setStatus(`Running ${event.tool}…`);
  }
  if (event.event === 'tool_end') {
    const row = traceRows.get(event.callId) || makeTraceRow(event);
    const duration = typeof event.elapsedMs === 'number' ? `${event.elapsedMs.toFixed(1)} ms` : 'duration unavailable';
    row.badge.textContent = `${event.isError ? 'Error' : 'Complete'} · ${duration}`;
    row.item.classList.add(event.isError ? 'tool-error' : 'tool-complete');
    row.output.textContent = format(event.output);
    row.details.open = event.isError === true;
    if (event.tool === 'search_papers' && !event.isError) addSources(event.output?.papers);
    if (event.tool === 'save_research_note' && !event.isError) showReceipt(event.output);
  }
  if (event.event === 'approval_requested') addTraceNotice('A note was proposed. Storage has not been invoked.');
  if (event.event === 'approval_decision') {
    addTraceNotice(event.approved ? 'Exact note content approved by the host.' : 'Note approval declined.');
    if (event.approved) { pending = undefined; notePanel.hidden = true; }
  }
  if (event.event === 'model_error') {
    const { httpStatus, category } = event;
    rateLimited ||= httpStatus === 429;
    const reason = Number.isInteger(httpStatus) ? `Gemini returned HTTP ${httpStatus}` : category || 'unavailable';
    addTraceNotice(httpStatus === 429 ? 'Provider returned HTTP 429. No automatic retry.' : `Model request error: ${reason}.`, 'error');
  }
  if (event.event !== 'run_result') return;
  runId = event.runId || runId;
  const result = event.result;
  if (result.status === 'approval_required') { showProposal(result); return; }
  pending = undefined;
  notePanel.hidden = true;
  if (result.status === 'answer') {
    byId('answer-placeholder').hidden = true;
    renderAnswer(result.text);
    setStatus('Response complete.', 'success');
  } else {
    rateLimited ||= result.code === 'RATE_LIMITED';
    setStatus(rateLimited ? rateLimitMessage() : result.message || 'The request stopped.', result.code === 'CANCELLED' ? '' : 'error');
  }
}

async function readResponseError(response) {
  let message = `Request failed (HTTP ${response.status}).`;
  try { const body = await response.json(); message = body.message || (typeof body.error === 'string' ? body.error : body.error?.message) || message; } catch { /* No raw response body is exposed. */ }
  const error = new Error(response.status === 429 ? `${message} Wait before trying again; no request is retried automatically.` : message);
  error.httpStatus = response.status;
  return error;
}

async function streamRequest(path, body) {
  busy = true;
  cancelRequested = false;
  streamController = new AbortController();
  updateControls();
  let sawResult = false;
  try {
    const response = await fetch(path, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: JSON.stringify(body), signal: streamController.signal });
    if (!response.ok) throw await readResponseError(response);
    if (!response.body) throw new Error('The server did not provide a response stream.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const acceptLine = (line) => {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      sawResult ||= event.event === 'run_result';
      handleEvent(event);
    };
    while (true) {
      const { value, done } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (buffer.length > 2 * 1024 * 1024) throw new Error('The response exceeded the display limit.');
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) { acceptLine(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); }
      if (done) break;
    }
    acceptLine(buffer);
    if (!sawResult) throw new Error('The connection ended before a final result was confirmed.');
  } catch (error) {
    streamController?.abort();
    if (error.name === 'AbortError') setStatus('Request cancelled. Check any saved receipt above; cancellation cannot undo an already committed note.');
    else setStatus(`${error.message || 'The request could not be completed.'}${savedReceipt ? ' The saved receipt above remains valid.' : ' No save success is confirmed unless a receipt is shown.'}`, 'error');
  } finally {
    busy = false;
    streamController = undefined;
    cancelRequested = false;
    updateControls();
    if (pending) byId('confirm-note').focus();
  }
}

function resetOutput() {
  pending = undefined;
  runId = undefined;
  rateLimited = false;
  savedReceipt = undefined;
  uncertainSave = false;
  executionCount = 0;
  traceRows.clear(); sourceUrls.clear();
  trace.replaceChildren(); byId('sources').replaceChildren(); answer.textContent = '';
  byId('trace-placeholder').hidden = false;
  byId('answer-placeholder').hidden = false;
  byId('sources-panel').hidden = true;
  byId('save-receipt').hidden = true;
  byId('execution-count').textContent = '0 tools';
  notePanel.hidden = true;
}

async function setImage(file) {
  if (busy || pending || !file) return;
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 3 * 1024 * 1024) {
    setStatus('Choose a PNG or JPEG image up to 3 MiB.', 'error'); imageInput.value = ''; return;
  }
  imageLoading = true; updateControls();
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('The image could not be read.')); reader.readAsDataURL(file);
    });
    imagePayload = { mimeType: file.type, data: String(dataUrl).split(',')[1] };
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    byId('preview-image').src = previewUrl;
    byId('image-name').textContent = file.name || 'Pasted image';
    byId('image-preview').hidden = false;
    byId('upload-area').classList.add('has-image');
    setStatus('Image ready. Add your question and ask the assistant.');
  } catch (error) { setStatus(error.message, 'error'); }
  finally { imageLoading = false; updateControls(); }
}

imageInput.addEventListener('change', () => setImage(imageInput.files?.[0]));
document.addEventListener('paste', (event) => {
  const file = [...(event.clipboardData?.items || [])].find((item) => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
  if (file && !busy && !pending && !imageLoading) { event.preventDefault(); setImage(file); }
});
byId('remove-image').addEventListener('click', () => {
  imagePayload = undefined; imageInput.value = '';
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  byId('preview-image').removeAttribute('src'); byId('image-preview').hidden = true;
  byId('upload-area').classList.remove('has-image'); setStatus('Image removed. You can still ask a text question.');
});
for (const button of document.querySelectorAll('.example-button')) button.addEventListener('click', () => { question.value = button.dataset.question; question.focus(); });
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy || pending || imageLoading || !providerConfigured || !question.value.trim()) return;
  resetOutput();
  await streamRequest('/api/runs', { question: question.value.trim(), ...(imagePayload ? { image: imagePayload } : {}) });
});
byId('confirm-note').addEventListener('click', async () => {
  if (busy || !pending || !runId) return;
  uncertainSave = true;
  await streamRequest(`/api/runs/${encodeURIComponent(runId)}/confirm`, structuredClone(pending));
});
async function cancelRun() {
  if (cancelRequested) return;
  if (!runId) { streamController?.abort(); return; }
  cancelRequested = true; updateControls();
  try {
    const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: '{}' });
    if (!response.ok) throw await readResponseError(response);
    if (!busy) {
      pending = undefined; notePanel.hidden = true; runId = undefined;
      setStatus(savedReceipt ? 'Cancelled. The saved receipt above remains valid.' : uncertainSave
        ? 'Cancelled. The save outcome was not confirmed; do not resubmit the note automatically.' : 'Proposed note cancelled. Nothing was saved.');
    }
    else setStatus('Cancellation requested. Waiting for the operation to stop…');
  } catch (error) { setStatus(error.message, 'error'); }
  finally { cancelRequested = false; updateControls(); }
}
cancelButton.addEventListener('click', cancelRun);
byId('cancel-note').addEventListener('click', cancelRun);

async function connect() {
  try {
    const response = await fetch('/api/session', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw await readResponseError(response);
    const session = await response.json(); csrfToken = session.csrfToken; providerConfigured = session.providerConfigured === true;
    if (!csrfToken) throw new Error('The server did not establish a browser session.');
    if (!providerConfigured) {
      byId('provider-notice').hidden = false;
      byId('provider-notice').textContent = 'Gemini is unavailable because the server has no API key configured. Configure it using the project setup instructions, then reload this page.';
      setStatus('Waiting for provider configuration.');
    } else setStatus('Ready. Add an image or start with a text question.');
  } catch (error) { setStatus(error.message || 'Could not connect to the research server. Reload to try again.', 'error'); }
  updateControls();
}
connect();
