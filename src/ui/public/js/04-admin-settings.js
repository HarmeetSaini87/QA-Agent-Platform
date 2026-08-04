// ══════════════════════════════════════════════════════════════════════════════
// SETTINGS
// ══════════════════════════════════════════════════════════════════════════════

// NL provider metadata — loaded from server on settings open
let _nlProviders = [];

// T3 LLM provider base URLs (auto-filled when provider selected)
const T3_BASE_URLS = {
  groq:       'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  opencode:   'https://opencode.ai/zen/go/v1',
  anthropic:  '',   // uses SDK natively
  openai:     'https://api.openai.com/v1',
  gemini:     'https://generativelanguage.googleapis.com/v1beta/openai',
  ollama:     'http://localhost:11434/v1',
  compatible: '',
};

// T3 model lists per provider
const T4_MODELS = {
  groq: [
    { value: 'llama-3.3-70b-versatile',  label: 'Llama 3.3 70B Versatile (recommended)' },
    { value: 'llama-3.1-8b-instant',     label: 'Llama 3.1 8B Instant (fastest, free)' },
    { value: 'mixtral-8x7b-32768',       label: 'Mixtral 8x7B' },
    { value: 'gemma2-9b-it',             label: 'Gemma 2 9B' },
  ],
  openrouter: [
    { value: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B (free)' },
    { value: 'google/gemini-2.0-flash-exp:free',        label: 'Gemini 2.0 Flash (free)' },
    { value: 'mistralai/mistral-7b-instruct:free',      label: 'Mistral 7B (free)' },
    { value: 'meta-llama/llama-3.1-8b-instruct:free',   label: 'Llama 3.1 8B (free)' },
    { value: 'deepseek/deepseek-r1:free',                label: 'DeepSeek R1 (free)' },
  ],
  opencode: [
    { value: 'kimi-k2.6',    label: 'Kimi K2.6 (recommended)' },
    { value: 'deepseek-v4',  label: 'DeepSeek V4' },
    { value: 'glm-5',        label: 'GLM-5' },
  ],
  anthropic: [
    { value: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 (fast, recommended)' },
    { value: 'claude-sonnet-4-5',         label: 'Claude Sonnet 4.5' },
    { value: 'claude-sonnet-5',           label: 'Claude Sonnet 5' },
    { value: 'claude-opus-4-8',           label: 'Claude Opus 4.8 (most capable)' },
  ],
  openai: [
    { value: 'gpt-4o-mini',   label: 'GPT-4o Mini (fast, recommended)' },
    { value: 'gpt-4o',        label: 'GPT-4o' },
    { value: 'gpt-4-turbo',   label: 'GPT-4 Turbo' },
    { value: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo' },
  ],
  gemini: [
    { value: 'gemini-2.0-flash',      label: 'Gemini 2.0 Flash (recommended)' },
    { value: 'gemini-2.0-flash-lite', label: 'Gemini 2.0 Flash Lite' },
    { value: 'gemini-1.5-flash',      label: 'Gemini 1.5 Flash' },
    { value: 'gemini-1.5-pro',        label: 'Gemini 1.5 Pro' },
  ],
  ollama: [
    { value: 'llama3.2',   label: 'Llama 3.2 (recommended)' },
    { value: 'llama3.1',   label: 'Llama 3.1' },
    { value: 'mistral',    label: 'Mistral' },
    { value: 'codellama',  label: 'CodeLlama' },
    { value: 'phi3',       label: 'Phi-3' },
  ],
  compatible: [
    { value: 'custom', label: 'Enter model name below' },
  ],
};

function t4PopulateModels(provider, selectEl, retainValue) {
  const models = T4_MODELS[provider] || [];
  selectEl.innerHTML = models.map(m =>
    `<option value="${m.value}"${m.value === retainValue ? ' selected' : ''}>${m.label}</option>`
  ).join('');

  if (retainValue && !models.find(m => m.value === retainValue)) {
    // saved model isn't in the list (e.g. provider changed) — add it at top
    const opt = new Option(retainValue + ' (saved)', retainValue, true, true);
    selectEl.insertBefore(opt, selectEl.firstChild);
  }
}

function t4ProviderChanged() {
  const providerEl = document.getElementById('t4Provider');
  const modelSel   = document.getElementById('t4Model');
  const baseField  = document.getElementById('t4BaseUrlField');
  const baseUrlEl  = document.getElementById('t4BaseUrl');
  if (!providerEl || !modelSel) return;

  const provider = providerEl.value || 'groq';
  const current  = modelSel.value;
  t4PopulateModels(provider, modelSel, current);

  // Always show Base URL field — auto-fill known providers
  if (baseField) baseField.style.display = '';
  if (baseUrlEl) {
    const autoUrl = T3_BASE_URLS[provider] || '';
    // Only auto-fill if user hasn't customised it or it matches a known auto-url
    const currentUrl = baseUrlEl.value.trim();
    const isKnown = Object.values(T3_BASE_URLS).includes(currentUrl) || currentUrl === '';
    if (isKnown) baseUrlEl.value = autoUrl;
    baseUrlEl.placeholder = autoUrl || 'https://your-endpoint.com/v1';
  }
}

function t4SettingsLoad(provider, savedModel) {
  const providerEl = document.getElementById('t4Provider');
  const modelSel   = document.getElementById('t4Model');
  const baseField  = document.getElementById('t4BaseUrlField');
  if (!providerEl || !modelSel) return;

  providerEl.value = provider || 'groq';
  t4PopulateModels(providerEl.value, modelSel, savedModel || '');
  if (baseField) baseField.style.display = '';
}

async function t3TestConnection() {
  const btn      = document.querySelector('[onclick="t3TestConnection()"]');
  const resultEl = document.getElementById('t3-test-result');
  const modelSel = document.getElementById('t4Model');
  const provider = (document.getElementById('t4Provider') || {}).value || '';
  const apiKey   = (document.getElementById('t4ApiKey')   || {}).value?.trim() || '';
  const baseUrl  = (document.getElementById('t4BaseUrl')  || {}).value?.trim() || '';

  if (btn) btn.disabled = true;
  if (resultEl) resultEl.textContent = '⏳ Testing connection...';

  try {
    // Step 1: Test connection (uses saved config)
    const r = await fetch('/api/admin/settings/test-llm', { method: 'POST' });
    const d = await r.json();
    if (!r.ok || !d.ok) {
      if (resultEl) resultEl.innerHTML = '<span style="color:var(--red-600)">❌ ' + (d.error || 'Failed') + '</span>';
      return;
    }

    // Step 2: Fetch available models from the provider
    if (resultEl) resultEl.textContent = '⏳ Fetching models...';
    try {
      const mr = await fetch('/api/admin/settings/llm-models', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ provider, apiKey, baseUrl }),
      });
      if (mr.ok) {
        const md = await mr.json();
        const models = md.models || [];
        if (models.length && modelSel) {
          const currentVal = modelSel.value;
          modelSel.innerHTML = models.map(m =>
            `<option value="${m.id}"${m.id === currentVal ? ' selected' : ''}>${m.label || m.id}</option>`
          ).join('');
          // If current value is valid keep it, else select first
          if (!models.find(m => m.id === currentVal) && modelSel.options.length) {
            modelSel.selectedIndex = 0;
          }
          if (resultEl) resultEl.innerHTML =
            `<span style="color:var(--green-600)">✅ Connected — ${models.length} model${models.length !== 1 ? 's' : ''} loaded</span>`;
        } else {
          if (resultEl) resultEl.innerHTML = '<span style="color:var(--green-600)">✅ Connected (no models listed by provider)</span>';
        }
      } else {
        // Connection OK but model list failed — still show success
        if (resultEl) resultEl.innerHTML = '<span style="color:var(--green-600)">✅ Connected — ' + (d.model || '') + '</span>';
      }
    } catch {
      if (resultEl) resultEl.innerHTML = '<span style="color:var(--green-600)">✅ Connected — ' + (d.model || '') + '</span>';
    }
  } catch (e) {
    if (resultEl) resultEl.innerHTML = '<span style="color:var(--red-600)">❌ Network error</span>';
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function settingsLoad() {
  const res = await fetch('/api/admin/settings');
  const data = await res.json();
  document.getElementById('set-app-name').value = data.appName ?? '';
  document.getElementById('set-timeout').value = data.sessionTimeoutMinutes ?? 60;
  document.getElementById('set-max-logins').value = data.maxFailedLogins ?? 5;
  document.getElementById('set-allow-reg').checked = !!data.allowRegistration;

  // Load NL provider metadata then restore saved settings
  try {
    const pr = await fetch('/api/nl-providers');
    if (pr.ok) _nlProviders = await pr.json();
  } catch { }

  const provSel = document.getElementById('set-nl-provider');
  if (provSel && data.nlProvider) provSel.value = data.nlProvider;
  nlProviderChanged(data);  // pass saved data to pre-fill fields

  const maxRowsEl = document.getElementById('set-data-file-max-rows');
  if (maxRowsEl) maxRowsEl.value = data.dataFileMaxRows ?? 500;

  // Resolver mode — absent means Legacy (the inert default). 'Resolver' is a valid
  // stored value but has no option here: it must not be selectable before qualification,
  // so fall back to Legacy in the dropdown rather than showing a blank select.
  const resolverEl = document.getElementById('set-resolver-mode');
  if (resolverEl) resolverEl.value = (data.resolverMode === 'Shadow') ? 'Shadow' : 'Legacy';

  // T4 LLM Config
  const t4 = (data.t4LlmConfig) || {};
  const t4EnabledEl  = document.getElementById('t4Enabled');
  const t4ApiKeyEl   = document.getElementById('t4ApiKey');
  const t4BaseUrlEl  = document.getElementById('t4BaseUrl');
  const t4TimeoutEl  = document.getElementById('t4TimeoutSec');
  if (t4EnabledEl)  t4EnabledEl.checked  = !!t4.enabled;
  t4SettingsLoad(t4.provider, t4.model);   // sets provider, populates model dropdown, hides/shows Base URL
  if (t4ApiKeyEl) { t4ApiKeyEl.value = ''; t4ApiKeyEl.placeholder = t4.t4ApiKeySet ? '(API key saved — leave blank to keep)' : 'sk-...'; }
  if (t4BaseUrlEl)  t4BaseUrlEl.value    = t4.baseUrl   || '';
  if (t4TimeoutEl)  t4TimeoutEl.value    = t4.timeoutMs ? Math.round(t4.timeoutMs / 1000) : 10;

  notifLoad(data.notifications ?? {});
  if (typeof jiraConfigLoad === 'function') jiraConfigLoad();
  if (typeof nlAliasLoad === 'function') nlAliasLoad();
  // NEW: Mobile Integrations
  mtSettingsLoad();
}

// NEW: Mobile Integrations section loader
async function mtSettingsLoad() {
  const r = await fetch('/api/mobile/providers/status');
  const providers = r.ok ? await r.json() : [];
  const el = document.getElementById('mt-settings-section');
  if (!el) return;
  el.innerHTML = providers
    .filter(function(p) { return p.id !== 'local'; })
    .map(function(p) {
      const keyLabel = p.id === 'pcloudy' ? 'API Key' : 'Access Key';
      const statusBadge = p.isConfigured
        ? '<span class="badge badge-success">● Connected</span>'
        : '<span class="badge badge-secondary">○ Not Set</span>';
      return '<div style="border:1px solid var(--border);border-radius:8px;padding:16px;margin-bottom:12px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">' +
          '<h4 style="margin:0">' + p.name + '</h4>' + statusBadge +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
          '<div><label class="form-label">Username / Email</label>' +
            '<input id="mt-cfg-user-' + p.id + '" type="text" class="form-input" placeholder="your@email.com"></div>' +
          '<div><label class="form-label">' + keyLabel + '</label>' +
            '<input id="mt-cfg-key-' + p.id + '" type="password" class="form-input" placeholder="••••••••••••"></div>' +
          '<button class="btn btn-primary" onclick="mtSaveProviderConfig(\'' + p.id + '\')">Save & Test Connection</button>' +
        '</div></div>';
    }).join('');
}

async function mtSaveProviderConfig(providerId) {
  const username = document.getElementById('mt-cfg-user-' + providerId)?.value ?? '';
  const credential = document.getElementById('mt-cfg-key-' + providerId)?.value ?? '';
  if (!username || !credential) { alert('Both username and key are required.'); return; }
  const r = await fetch('/api/mobile/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: providerId, username, credential }),
  });
  if (r.ok) { alert('Saved successfully.'); mtSettingsLoad(); }
  else alert('Save failed: ' + await r.text());
}

async function settingsSave() {
  modClearAlert('settings-alert');
  const keyVal = document.getElementById('set-nl-key')?.value.trim();
  const customModel = document.getElementById('set-nl-model-custom')?.value.trim();
  const selectModel = document.getElementById('set-nl-model-select')?.value || '';
  const body = {
    appName: document.getElementById('set-app-name').value.trim(),
    sessionTimeoutMinutes: parseInt(document.getElementById('set-timeout').value) || 60,
    maxFailedLogins: parseInt(document.getElementById('set-max-logins').value) || 5,
    allowRegistration: document.getElementById('set-allow-reg').checked,
    dataFileMaxRows: parseInt(document.getElementById('set-data-file-max-rows')?.value) || 500,
    // Only send a value the control actually offers. Never send undefined: the PUT handler
    // spreads the body over the stored record, and an explicit undefined would delete the
    // key on write — the same class of silent field loss that wiped these settings before.
    resolverMode: (document.getElementById('set-resolver-mode')?.value === 'Shadow') ? 'Shadow' : 'Legacy',
    nlProvider: document.getElementById('set-nl-provider')?.value || '',
    nlModel: customModel || selectModel || '',
    nlBaseUrl: document.getElementById('set-nl-baseurl')?.value.trim() || '',
    ...(keyVal ? { nlApiKey: keyVal } : {}),
    t4LlmConfig: {
      enabled:   !!(document.getElementById('t4Enabled') && document.getElementById('t4Enabled').checked),
      provider:  (document.getElementById('t4Provider')  && document.getElementById('t4Provider').value)  || 'anthropic',
      model:     (document.getElementById('t4Model')     && document.getElementById('t4Model').value.trim())     || undefined,
      apiKey:    (document.getElementById('t4ApiKey')    && document.getElementById('t4ApiKey').value.trim())    || undefined,
      baseUrl:   (document.getElementById('t4BaseUrl')   && document.getElementById('t4BaseUrl').value.trim())   || undefined,
      timeoutMs: parseInt((document.getElementById('t4TimeoutSec') && document.getElementById('t4TimeoutSec').value) || '10', 10) * 1000 || 10000,
    },
  };
  const res = await fetch('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (res.ok) {
    modAlert('settings-alert', 'success', 'Settings saved successfully');
    if (keyVal) {
      const el = document.getElementById('set-nl-key');
      if (el) { el.value = ''; el.placeholder = '●●●●●●●●●●●● (saved)'; }
      const hint = document.getElementById('nl-key-set-hint');
      if (hint) hint.style.display = '';
    }
    settingsLoad();
  } else {
    modAlert('settings-alert', 'error', data.error || 'Error saving settings');
  }
}

function toggleApiKeyVisibility() {
  const el = document.getElementById('set-nl-key');
  if (!el) return;
  el.type = el.type === 'password' ? 'text' : 'password';
}

function nlProviderChanged(savedData) {
  const provId = document.getElementById('set-nl-provider')?.value || '';
  const prov = _nlProviders.find(p => p.id === provId);

  const helpEl = document.getElementById('nl-help-text');
  const keyField = document.getElementById('nl-key-field');
  const urlField = document.getElementById('nl-url-field');
  const mdlField = document.getElementById('nl-model-field');
  const statusEl = document.getElementById('set-nl-status');

  if (!provId || !prov) {
    if (helpEl) { helpEl.style.display = 'none'; helpEl.textContent = ''; }
    if (keyField) keyField.style.display = 'none';
    if (urlField) urlField.style.display = 'none';
    if (mdlField) mdlField.style.display = 'none';
    if (statusEl) { statusEl.textContent = 'NL Suggestion disabled.'; statusEl.style.color = 'var(--neutral-400)'; }
    return;
  }

  // Help text
  if (helpEl) { helpEl.textContent = prov.helpText || ''; helpEl.style.display = ''; }

  // API Key field
  if (keyField) {
    keyField.style.display = prov.needsKey ? '' : 'none';
    const keyInput = document.getElementById('set-nl-key');
    if (keyInput && prov.keyPlaceholder) keyInput.placeholder = prov.keyPlaceholder;
    const hint = document.getElementById('nl-key-set-hint');
    if (hint) hint.style.display = (savedData?.nlApiKeySet && prov.needsKey) ? '' : 'none';
  }

  // Base URL field
  if (urlField) {
    urlField.style.display = prov.needsUrl ? '' : 'none';
    const urlInput = document.getElementById('set-nl-baseurl');
    if (urlInput) {
      if (prov.urlPlaceholder) urlInput.placeholder = prov.urlPlaceholder;
      if (savedData?.nlBaseUrl && !urlInput.value) urlInput.value = savedData.nlBaseUrl;
    }
  }

  // Model field
  if (mdlField) {
    mdlField.style.display = '';
    const sel = document.getElementById('set-nl-model-select');
    const customInput = document.getElementById('set-nl-model-custom');
    if (sel) {
      sel.innerHTML = prov.modelOptions.map(o =>
        `<option value="${escHtml(o.value)}">${escHtml(o.label)}</option>`
      ).join('') || '<option value="">— type model name below —</option>';
      if (savedData?.nlModel) {
        const match = prov.modelOptions.find(o => o.value === savedData.nlModel);
        if (match) sel.value = savedData.nlModel;
        else if (customInput) customInput.value = savedData.nlModel;
      } else {
        sel.value = prov.defaultModel || (prov.modelOptions[0]?.value || '');
      }
    }
  }

  // Status
  if (statusEl) {
    const keyOk = !prov.needsKey || savedData?.nlApiKeySet;
    const urlOk = !prov.needsUrl || (savedData?.nlBaseUrl || provId === 'ollama');
    if (keyOk && urlOk) {
      statusEl.textContent = `✓ ${prov.label} configured — NL Suggestion active`;
      statusEl.style.color = '#4ec9b0';
    } else {
      statusEl.textContent = `Configure credentials above then Save Settings to activate.`;
      statusEl.style.color = 'var(--neutral-400)';
    }
  }
}

function nlModelSelectChanged() {
  const sel = document.getElementById('set-nl-model-select');
  const custom = document.getElementById('set-nl-model-custom');
  if (sel?.value && custom) custom.value = '';
}

// ── Notification Settings ─────────────────────────────────────────────────────

function notifToggleSection(which, enabled) {
  const bodyEl = document.getElementById(`notif-${which}-body`);
  if (bodyEl) bodyEl.style.display = enabled ? '' : 'none';
}

function notifLoad(n) {
  const g = (id, def) => { const el = document.getElementById(id); if (el) el[el.type === 'checkbox' ? 'checked' : 'value'] = (n[def[0]] !== undefined ? n[def[0]] : def[1]); };
  // Trigger rules
  const onF = document.getElementById('notif-on-failure'); if (onF) onF.checked = n.notifyOnFailure !== false;
  const onS = document.getElementById('notif-on-success'); if (onS) onS.checked = !!n.notifyOnSuccess;
  const onA = document.getElementById('notif-on-always'); if (onA) onA.checked = !!n.notifyOnAlways;
  // Email
  const emailEn = document.getElementById('notif-email-enabled'); if (emailEn) { emailEn.checked = !!n.emailEnabled; notifToggleSection('email', !!n.emailEnabled); }
  document.getElementById('notif-smtp-host').value = n.smtpHost ?? '';
  document.getElementById('notif-smtp-port').value = n.smtpPort ?? 587;
  document.getElementById('notif-smtp-user').value = n.smtpUser ?? '';
  document.getElementById('notif-smtp-pass').value = n.smtpPass ?? '';
  document.getElementById('notif-email-from').value = n.emailFrom ?? '';
  document.getElementById('notif-email-to').value = n.emailTo ?? '';
  const secureEl = document.getElementById('notif-smtp-secure'); if (secureEl) secureEl.checked = !!n.smtpSecure;
  // Slack
  const slackEn = document.getElementById('notif-slack-enabled'); if (slackEn) { slackEn.checked = !!n.slackEnabled; notifToggleSection('slack', !!n.slackEnabled); }
  document.getElementById('notif-slack-webhook').value = n.slackWebhook ?? '';
  // Teams
  const teamsEn = document.getElementById('notif-teams-enabled'); if (teamsEn) { teamsEn.checked = !!n.teamsEnabled; notifToggleSection('teams', !!n.teamsEnabled); }
  document.getElementById('notif-teams-webhook').value = n.teamsWebhook ?? '';
}

function notifCollect() {
  const v = id => document.getElementById(id)?.value ?? '';
  const c = id => document.getElementById(id)?.checked ?? false;
  return {
    notifyOnFailure: c('notif-on-failure'),
    notifyOnSuccess: c('notif-on-success'),
    notifyOnAlways: c('notif-on-always'),
    emailEnabled: c('notif-email-enabled'),
    smtpHost: v('notif-smtp-host').trim(),
    smtpPort: parseInt(v('notif-smtp-port')) || 587,
    smtpSecure: c('notif-smtp-secure'),
    smtpUser: v('notif-smtp-user').trim(),
    smtpPass: v('notif-smtp-pass'),
    emailFrom: v('notif-email-from').trim(),
    emailTo: v('notif-email-to').trim(),
    slackEnabled: c('notif-slack-enabled'),
    slackWebhook: v('notif-slack-webhook').trim(),
    teamsEnabled: c('notif-teams-enabled'),
    teamsWebhook: v('notif-teams-webhook').trim(),
  };
}

async function notifSave() {
  modClearAlert('notif-alert');
  const body = { notifications: notifCollect() };
  const res = await fetch('/api/admin/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (res.ok) modAlert('notif-alert', 'success', 'Notification settings saved');
  else modAlert('notif-alert', 'error', data.error || 'Error saving');
}

async function notifTest() {
  modClearAlert('notif-alert');
  modAlert('notif-alert', 'info', 'Sending test notification…');
  const res = await fetch('/api/admin/settings/test-notification', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  const data = await res.json();
  if (data.success) {
    modAlert('notif-alert', 'success', 'Test notification sent successfully to all enabled channels');
  } else {
    const errs = Object.entries(data.errors || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('; ');
    modAlert('notif-alert', 'error', errs || data.error || 'Test notification failed — check server logs');
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// PROJECTS
// ══════════════════════════════════════════════════════════════════════════════
// Common Data
// ══════════════════════════════════════════════════════════════════════════════


// ── NL Alias Map ──────────────────────────────────────────────────────────

let _nlAliasData = {};
let _nlAliasPage = 0;
const _NL_ALIAS_PAGE_SIZE = 20;
let _nlAliasSearch = '';

function _nlAliasFilteredEntries() {
  const q = _nlAliasSearch.toLowerCase().trim();
  const all = Object.entries(_nlAliasData);
  if (!q) return all;
  return all.filter(([loc, phrases]) =>
    loc.toLowerCase().includes(q) ||
    (Array.isArray(phrases) && phrases.some(p => p.toLowerCase().includes(q)))
  );
}

function _nlAliasRender() {
  const listEl = document.getElementById('nl-alias-list');
  const infoEl = document.getElementById('nl-alias-info');
  if (!listEl) return;

  const filtered = _nlAliasFilteredEntries();
  const total    = filtered.length;
  const pages    = Math.ceil(total / _NL_ALIAS_PAGE_SIZE) || 1;
  _nlAliasPage   = Math.min(_nlAliasPage, pages - 1);
  const slice    = filtered.slice(_nlAliasPage * _NL_ALIAS_PAGE_SIZE, (_nlAliasPage + 1) * _NL_ALIAS_PAGE_SIZE);

  if (infoEl) {
    const start = total ? _nlAliasPage * _NL_ALIAS_PAGE_SIZE + 1 : 0;
    const end   = Math.min((_nlAliasPage + 1) * _NL_ALIAS_PAGE_SIZE, total);
    infoEl.textContent = total ? `Showing ${start}–${end} of ${total}` : 'No matches.';
  }

  if (!total) {
    listEl.innerHTML = '<span style="font-size:12px;color:var(--neutral-500)">No aliases yet. Add a row below.</span>';
    _nlAliasPagRender(0, 0);
    return;
  }

  // find original key index for rename/update (search may reorder)
  listEl.innerHTML = slice.map(([loc, phrases]) => {
    const escapedLoc     = _escHtml(loc);
    const escapedPhrases = _escHtml(Array.isArray(phrases) ? phrases.join(', ') : '');
    return `
      <div style="display:grid;grid-template-columns:1fr 2fr auto;gap:6px;align-items:center;margin-bottom:5px">
        <input class="fm-input" style="font-size:12px" value="${escapedLoc}"
          placeholder="Locator Name (exact)"
          data-orig="${escapedLoc}"
          onchange="nlAliasRenameKey(this.dataset.orig, this.value); this.dataset.orig=this.value" />
        <input class="fm-input" style="font-size:12px" value="${escapedPhrases}"
          placeholder="alias one, alias two, alias three"
          onchange="nlAliasUpdatePhrases('${escapedLoc}', this.value)" />
        <button class="btn btn-outline btn-sm" style="color:#f48771;border-color:#f48771;padding:2px 8px;min-width:28px"
          onclick="nlAliasDeleteRow('${escapedLoc}')">✕</button>
      </div>`;
  }).join('');

  _nlAliasPagRender(pages, _nlAliasPage);
}

function _nlAliasPagRender(pages, current) {
  const pagEl = document.getElementById('nl-alias-pagination');
  if (!pagEl) return;
  if (pages <= 1) { pagEl.innerHTML = ''; return; }
  pagEl.innerHTML = `
    <button class="btn btn-outline btn-sm" ${current === 0 ? 'disabled' : ''}
      onclick="_nlAliasPage=${current-1};_nlAliasRender()">&#8592; Prev</button>
    <span style="font-size:12px;color:var(--neutral-400)">Page ${current+1} / ${pages}</span>
    <button class="btn btn-outline btn-sm" ${current >= pages-1 ? 'disabled' : ''}
      onclick="_nlAliasPage=${current+1};_nlAliasRender()">Next &#8594;</button>`;
}

async function nlAliasLoad() {
  try {
    const res = await fetch('/api/nl/aliases');
    if (!res.ok) return;
    _nlAliasData = await res.json();
    _nlAliasPage = 0;
    _nlAliasRender();
  } catch { /* silently ignore */ }
}

function nlAliasSearch(q) {
  _nlAliasSearch = q;
  _nlAliasPage   = 0;
  _nlAliasRender();
}

function nlAliasRenameKey(oldKey, newKey) {
  newKey = newKey.trim();
  if (!newKey || newKey === oldKey || !Object.prototype.hasOwnProperty.call(_nlAliasData, oldKey)) return;
  const rebuilt = {};
  for (const [k, v] of Object.entries(_nlAliasData)) rebuilt[k === oldKey ? newKey : k] = v;
  _nlAliasData = rebuilt;
}

function nlAliasUpdatePhrases(key, raw) {
  if (!Object.prototype.hasOwnProperty.call(_nlAliasData, key)) return;
  _nlAliasData[key] = raw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
}

function nlAliasDeleteRow(key) {
  delete _nlAliasData[key];
  _nlAliasRender();
}

function nlAliasAddRow() {
  const locEl = document.getElementById('nl-alias-new-loc');
  const phEl  = document.getElementById('nl-alias-new-phrases');
  if (!locEl || !phEl) return;
  const loc     = locEl.value.trim();
  const phrases = phEl.value.split(',').map(s => s.trim()).filter(Boolean).slice(0, 10);
  if (!loc) { locEl.focus(); return; }
  _nlAliasData[loc] = phrases;
  locEl.value       = '';
  phEl.value        = '';
  _nlAliasSearch    = '';
  _nlAliasPage      = 0;
  const searchEl = document.getElementById('nl-alias-search');
  if (searchEl) searchEl.value = '';
  _nlAliasRender();
}

async function nlAliasSave() {
  try {
    const res = await fetch('/api/nl/aliases', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(_nlAliasData),
    });
    const data = await res.json();
    const resultEl = document.getElementById('nl-alias-test-result');
    if (resultEl) {
      resultEl.textContent = res.ok ? '✓ Saved' : ('✗ ' + (data.error || 'Error'));
      resultEl.style.color = res.ok ? '#4ec9b0' : '#f48771';
      setTimeout(() => { resultEl.textContent = ''; resultEl.style.color = ''; }, 2000);
    }
  } catch {
    const resultEl = document.getElementById('nl-alias-test-result');
    if (resultEl) { resultEl.textContent = '✗ Network error'; resultEl.style.color = '#f48771'; }
  }
}

function nlAliasTest() {
  const input = document.getElementById('nl-alias-test-input');
  const resultEl = document.getElementById('nl-alias-test-result');
  if (!input || !input.value.trim() || !resultEl) return;
  const phrase = input.value.trim().toLowerCase().replace(/\b(the|a|an)\b/g, '').replace(/\s+/g, ' ').trim();
  // direct alias map lookup — check if phrase matches any alias for any locator
  let matched = null;
  for (const [loc, aliases] of Object.entries(_nlAliasData)) {
    if (!Array.isArray(aliases)) continue;
    for (const alias of aliases) {
      const normAlias = alias.toLowerCase().replace(/\b(the|a|an)\b/g, '').replace(/\s+/g, ' ').trim();
      if (normAlias === phrase) { matched = loc; break; }
    }
    if (matched) break;
  }
  try {
    if (matched) {
      resultEl.textContent = `→ ${matched}`;
      resultEl.style.color = '#4ec9b0';
    } else {
      resultEl.textContent = 'No match';
      resultEl.style.color = 'var(--neutral-500)';
    }
  } catch {
    resultEl.textContent = '✗ Network error';
    resultEl.style.color = '#f48771';
  }
}

// ── Server Restart (dev convenience — monitor auto-restores within 30s) ──────

async function adminRestartServer() {
  const btn = document.getElementById('btn-restart-server');
  if (!confirm('Restart the server? It will be unavailable for ~30 seconds while the monitor restores it.')) return;
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Restarting…'; }
  try {
    await fetch('/api/admin/restart-server', { method: 'POST' });
  } catch { /* expected — server dies mid-response */ }
  if (btn) btn.textContent = '✓ Restarting — page will reload';
  // Poll until server is back, then reload
  const poll = setInterval(async () => {
    try {
      const r = await fetch('/api/health');
      if (r.ok) { clearInterval(poll); window.location.reload(); }
    } catch { /* still down */ }
  }, 2000);
}
