(() => {
  const TOKEN_KEY = 'resume_analyser_jwt';
  let authMode = 'login';
  let selectedFile = null;

  const el = (id) => document.getElementById(id);
  const authCard = el('authCard');
  const workspaceCard = el('workspaceCard');
  const userStatus = el('userStatus');
  const userEmailLabel = el('userEmailLabel');
  const tabLogin = el('tabLogin');
  const tabRegister = el('tabRegister');
  const fullNameGroup = el('fullNameGroup');
  const fullNameInput = el('fullNameInput');
  const emailInput = el('emailInput');
  const passwordInput = el('passwordInput');
  const authSubmitBtn = el('authSubmitBtn');
  const authError = el('authError');
  const logoutBtn = el('logoutBtn');

  const uploadArea = el('uploadArea');
  const fileInput = el('fileInput');
  const fileSelectedLabel = el('fileSelectedLabel');
  const resumeTextInput = el('resumeTextInput');
  const jobDescInput = el('jobDescInput');
  const analyzeBtn = el('analyzeBtn');
  const analyzeError = el('analyzeError');
  const reportContainer = el('reportContainer');
  const historyList = el('historyList');

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  function setToken(token) {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  }

  function showError(target, msg) {
    target.textContent = msg;
    target.hidden = !msg;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function appendSection(parent, heading, contentNodes) {
    const box = document.createElement('div');
    box.className = 'report-section';
    const h3 = document.createElement('h4');
    h3.textContent = heading;
    box.appendChild(h3);
    for (const child of contentNodes) box.appendChild(child);
    parent.appendChild(box);
  }

  function renderBulletList(items) {
    const ul = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      li.textContent = String(item);
      ul.appendChild(li);
    }
    return ul;
  }

  function renderAnalysis(analysis) {
    clearChildren(reportContainer);

    const scoreBanner = document.createElement('div');
    scoreBanner.className = 'score-banner';
    const scoreVal = document.createElement('div');
    scoreVal.className = 'score-big';
    scoreVal.textContent = `${analysis.atsScore}/100`;
    const meta = document.createElement('div');
    meta.className = 'score-meta';
    meta.textContent = `Keywords: ${analysis.keywordMatchRate}% | Sections: ${analysis.sectionScore}% | Impact: ${analysis.quantificationScore}% | Engine: ${analysis.provider}`;
    scoreBanner.appendChild(scoreVal);
    scoreBanner.appendChild(meta);
    reportContainer.appendChild(scoreBanner);

    const summaryP = document.createElement('p');
    summaryP.textContent = analysis.summary;
    appendSection(reportContainer, 'Executive Summary', [summaryP]);

    const fitP = document.createElement('p');
    fitP.textContent = analysis.jobFit;
    appendSection(reportContainer, 'Role Fit Assessment', [fitP]);

    if (analysis.matchedSkills?.length) {
      const p = document.createElement('p');
      p.textContent = analysis.matchedSkills.join(', ');
      appendSection(reportContainer, 'Matched Technical Skills', [p]);
    }
    if (analysis.missingSkills?.length) {
      const p = document.createElement('p');
      p.textContent = analysis.missingSkills.join(', ');
      appendSection(reportContainer, 'Skill Gaps Detected', [p]);
    }
    if (analysis.strengths?.length) {
      appendSection(reportContainer, 'Key Strengths', [renderBulletList(analysis.strengths)]);
    }
    if (analysis.recommendations?.length) {
      appendSection(reportContainer, 'Actionable Recommendations', [renderBulletList(analysis.recommendations)]);
    }
  }

  async function apiFetch(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const tok = getToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch(path, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error?.message || `Request failed (${res.status})`);
    }
    return data;
  }

  async function refreshHistory() {
    clearChildren(historyList);
    try {
      const { analyses } = await apiFetch('/api/analyses');
      if (!analyses.length) {
        const li = document.createElement('li');
        li.className = 'muted';
        li.textContent = 'No analyses saved yet.';
        historyList.appendChild(li);
        return;
      }
      for (const rec of analyses) {
        const li = document.createElement('li');
        li.className = 'history-item';

        const infoBtn = document.createElement('button');
        infoBtn.type = 'button';
        infoBtn.className = 'history-load-btn';
        infoBtn.textContent = `${rec.fileName} — ATS ${rec.atsScore}/100 (${new Date(rec.createdAt).toLocaleString()})`;
        infoBtn.addEventListener('click', () => renderAnalysis(rec.result));

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/analyses/${encodeURIComponent(rec.id)}`, { method: 'DELETE' });
            await refreshHistory();
          } catch (err) {
            showError(analyzeError, err instanceof Error ? err.message : 'Unable to delete record');
          }
        });

        li.appendChild(infoBtn);
        li.appendChild(delBtn);
        historyList.appendChild(li);
      }
    } catch (err) {
      const li = document.createElement('li');
      li.className = 'error-banner';
      li.textContent = err instanceof Error ? err.message : 'Unable to load history';
      historyList.appendChild(li);
    }
  }

  async function verifySession() {
    if (!getToken()) {
      authCard.hidden = false;
      workspaceCard.hidden = true;
      userStatus.hidden = true;
      return;
    }
    try {
      const { user } = await apiFetch('/api/auth/me');
      userEmailLabel.textContent = `${user.fullName} (${user.email})`;
      authCard.hidden = true;
      workspaceCard.hidden = false;
      userStatus.hidden = false;
      await refreshHistory();
    } catch {
      setToken('');
      authCard.hidden = false;
      workspaceCard.hidden = true;
      userStatus.hidden = true;
    }
  }

  tabLogin.addEventListener('click', () => {
    authMode = 'login';
    tabLogin.classList.add('active');
    tabRegister.classList.remove('active');
    fullNameGroup.hidden = true;
    authSubmitBtn.textContent = 'Sign In';
    showError(authError, '');
  });

  tabRegister.addEventListener('click', () => {
    authMode = 'register';
    tabRegister.classList.add('active');
    tabLogin.classList.remove('active');
    fullNameGroup.hidden = false;
    authSubmitBtn.textContent = 'Create Account';
    showError(authError, '');
  });

  el('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    showError(authError, '');
    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body = authMode === 'register'
        ? { email: emailInput.value, password: passwordInput.value, fullName: fullNameInput.value }
        : { email: emailInput.value, password: passwordInput.value };
      const { token } = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(body) });
      setToken(token);
      await verifySession();
    } catch (err) {
      showError(authError, err instanceof Error ? err.message : 'Authentication failed');
    }
  });

  logoutBtn.addEventListener('click', async () => {
    setToken('');
    await verifySession();
  });

  uploadArea.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', (e) => {
    const f = e.target.files?.[0] || null;
    selectedFile = f;
    if (f) {
      fileSelectedLabel.textContent = `Selected: ${f.name} (${Math.round(f.size / 1024)} KB)`;
      fileSelectedLabel.hidden = false;
    } else {
      fileSelectedLabel.hidden = true;
    }
  });

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read selected file'));
      reader.readAsDataURL(file);
    });
  }

  analyzeBtn.addEventListener('click', async () => {
    showError(analyzeError, '');
    analyzeBtn.disabled = true;
    analyzeBtn.textContent = 'Analyzing...';
    try {
      const payload = {
        jobDescription: jobDescInput.value.trim(),
      };
      if (selectedFile) {
        payload.fileName = selectedFile.name;
        payload.mimeType = selectedFile.type || 'application/octet-stream';
        payload.fileBase64 = await readFileAsBase64(selectedFile);
      } else {
        payload.fileName = 'pasted-resume.txt';
        payload.resumeText = resumeTextInput.value;
      }

      const data = await apiFetch('/api/analyze', { method: 'POST', body: JSON.stringify(payload) });
      renderAnalysis(data.analysis);
      selectedFile = null;
      fileInput.value = '';
      fileSelectedLabel.hidden = true;
      await refreshHistory();
    } catch (err) {
      showError(analyzeError, err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      analyzeBtn.disabled = false;
      analyzeBtn.textContent = 'Run ATS & AI Analysis';
    }
  });

  void verifySession();
})();
