(() => {
  "use strict";
  const DB_NAME = "master-duo-local";
  const DB_VERSION = 1;
  const STORE = "projects";
  const $ = (id) => document.getElementById(id);
  let db;
  let activeId = null;
  let activeFileId = null;
  let saveTimer = null;
  let pendingDeleteProjectId = null;
  let runtimeFrame = null;
  let runtimeWorker = null;
  let runtimeWorkerUrl = null;
  let runtimeTimer = null;
  let runtimeRunId = 0;
  let runtimeHadError = false;
  let runtimeErrorShown = false;
  let runtimeFileName = "";
  let runtimeErrorLine = 0;
  let runtimeErrorColumn = 0;
  let runtimeErrorFileId = null;
  let runtimeErrorSourceLine = "";
  let runtimeRunFileId = null;
  let runtimeMessageHandler = null;

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return reject(new Error("이 브라우저에서 로컬 데이터베이스를 사용할 수 없습니다."));
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE, { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("저장소를 열지 못했습니다."));
    });
  }
  function transaction(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let request;
      try { request = action(store); } catch (error) { reject(error); return; }
      tx.oncomplete = () => resolve(request ? request.result : undefined);
      tx.onerror = () => reject(tx.error || new Error("저장 작업 실패"));
      tx.onabort = () => reject(tx.error || new Error("저장 작업이 취소되었습니다."));
    });
  }
  const allProjects = () => transaction("readonly", store => store.getAll());
  const putProject = project => transaction("readwrite", store => store.put(project));
  function makeId(prefix = "p") {
    return prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }
  function makeFile(name, content = "") {
    return { id: makeId("f"), name, content };
  }
  function normalizeProject(project) {
    if (!Array.isArray(project.trashFiles)) project.trashFiles = [];
    if (!Array.isArray(project.files) || !project.files.length) {
      const legacyName = typeof project.fileName === "string" && project.fileName ? project.fileName : "main.js";
      const legacyContent = typeof project.content === "string" ? project.content : "";
      project.files = [makeFile(legacyName, legacyContent)];
    } else {
      project.files = project.files.map(file => ({
        id: typeof file.id === "string" && file.id ? file.id : makeId("f"),
        name: typeof file.name === "string" && file.name ? file.name : "untitled.js",
        content: typeof file.content === "string" ? file.content : ""
      }));
    }
    if (!project.files.some(file => file.id === project.activeFileId)) project.activeFileId = project.files[0].id;
    const active = project.files.find(file => file.id === project.activeFileId);
    project.fileName = active.name;
    project.content = active.content;
    return project;
  }
  function showStatus(message, error = false) {
    $("storage-status").textContent = message;
    $("storage-status").style.color = error ? "#ff9b9b" : "";
  }
  function showImportStatus(message, error = false) {
    const status = $("import-status");
    if (!status) return;
    status.textContent = message;
    status.classList.remove("hidden", "success", "error");
    status.classList.add(error ? "error" : "success");
  }
  function escapeText(value) {
    return String(value).replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  }
  async function refreshProjects() {
    const projects = (await allProjects()).sort((a,b) => b.updatedAt - a.updatedAt);
    const list = $("project-list");
    list.innerHTML = "";
    if (!projects.length) {
      list.innerHTML = '<p class="muted">아직 프로젝트가 없습니다.</p>';
      return;
    }
    for (const raw of projects) {
      const project = normalizeProject(raw);
      const row = document.createElement("div");
      row.className = "project-row";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "project-item" + (project.id === activeId ? " active" : "");
      button.innerHTML = escapeText(project.name) + '<small>파일 ' + project.files.length + '개 · ' + new Date(project.updatedAt).toLocaleDateString("ko-KR") + '</small>';
      button.addEventListener("click", () => openProject(project.id).catch(error => showStatus(error.message, true)));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "project-delete";
      remove.setAttribute("aria-label", project.name + " 프로젝트 삭제");
      remove.title = "프로젝트 삭제";
      remove.textContent = "삭제";
      remove.addEventListener("click", () => openProjectDeleteDialog(project.id, project.name));
      row.append(button, remove);
      list.appendChild(row);
    }
  }
  async function getActiveProject() {
    const projects = await allProjects();
    const project = projects.find(item => item.id === activeId);
    return project ? normalizeProject(project) : null;
  }
  function renderFiles(project) {
    const list = $("file-list");
    list.innerHTML = "";
    for (const file of project.files) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "file-item" + (file.id === activeFileId ? " active" : "");
      button.textContent = file.name;
      button.addEventListener("click", () => switchFile(file.id).catch(error => showStatus(error.message, true)));
      list.appendChild(button);
    }
    $("file-count").textContent = project.files.length + "개";
    $("file-label").textContent = project.files.find(file => file.id === activeFileId)?.name || "파일";
    $("delete-file").disabled = project.files.length <= 1;
    $("trash-file-count").textContent = project.trashFiles.length ? String(project.trashFiles.length) : "";
  }
  async function createProject(name) {
    const now = Date.now();
    const firstFile = makeFile("main.js", "// " + name.trim() + "\n// MASTER DUO 2.0\n");
    const project = {
      id: makeId(), name: name.trim(), createdAt: now, updatedAt: now,
      files: [firstFile], activeFileId: firstFile.id,
      fileName: firstFile.name, content: firstFile.content
    };
    await putProject(project);
    await openProject(project.id);
  }
  async function openProject(id) {
    stopRuntime(false);
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveActive();
    }
    const projects = await allProjects();
    const raw = projects.find(item => item.id === id);
    if (!raw) return;
    const project = normalizeProject(raw);
    activeId = id;
    activeFileId = project.activeFileId;
    project.updatedAt = project.updatedAt || Date.now();
    await putProject(project);
    $("layout").classList.remove("show-projects");
    $("welcome").classList.add("hidden");
    $("editor-view").classList.remove("hidden");
    $("active-project-name").textContent = project.name;
    $("code-editor").value = project.files.find(file => file.id === activeFileId).content;
    updateLineNumbers();
    updateCursorPosition();
    $("save-state").textContent = "저장됨";
    renderFiles(project);
    await refreshProjects();
  }
  async function saveActive() {
    if (!activeId || !db) return;
    const project = await getActiveProject();
    if (!project) return;
    const activeFile = project.files.find(file => file.id === activeFileId);
    if (!activeFile) return;
    activeFile.content = $("code-editor").value;
    project.activeFileId = activeFileId;
    project.fileName = activeFile.name;
    project.content = activeFile.content;
    project.updatedAt = Date.now();
    await putProject(project);
    $("save-state").textContent = "저장됨";
    renderFiles(project);
    await refreshProjects();
  }
  function scheduleSave() {
    $("save-state").textContent = "저장 중…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveActive().catch(error => {
        $("save-state").textContent = "저장 실패";
        showStatus(error.message, true);
      });
    }, 350);
  }
  async function switchFile(fileId) {
    stopRuntime(false);
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveActive();
    }
    const project = await getActiveProject();
    if (!project) return;
    const file = project.files.find(item => item.id === fileId);
    if (!file) return;
    activeFileId = file.id;
    project.activeFileId = file.id;
    project.fileName = file.name;
    project.content = file.content;
    await putProject(project);
    $("code-editor").value = file.content;
    updateLineNumbers();
    updateCursorPosition();
    $("save-state").textContent = "저장됨";
    renderFiles(project);
  }
  async function addFile() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveActive();
    }
    const project = await getActiveProject();
    if (!project) return;
    if (project.files.length >= 100) return showStatus("프로젝트당 파일은 최대 100개까지 만들 수 있습니다.", true);
    const input = window.prompt("새 파일 이름을 입력하세요. (예: app.js)", "new-file.js");
    if (input === null) return;
    const name = input.trim().split(/[\\/]/).pop();
    if (!name || name.length > 100 || name === "." || name === "..") return showStatus("파일 이름을 확인해 주세요.", true);
    if (project.files.some(file => file.name.toLowerCase() === name.toLowerCase())) return showStatus("같은 이름의 파일이 이미 있습니다.", true);
    const file = makeFile(name, "");
    project.files.push(file);
    project.activeFileId = file.id;
    project.fileName = file.name;
    project.content = file.content;
    project.updatedAt = Date.now();
    await putProject(project);
    activeFileId = file.id;
    $("code-editor").value = "";
    updateLineNumbers();
    updateCursorPosition();
    $("save-state").textContent = "저장됨";
    renderFiles(project);
    await refreshProjects();
    $("code-editor").focus();
    showStatus("새 파일을 만들었습니다: " + name);
  }
  function openRenameDialog() {
    // Open the UI synchronously; do not wait for IndexedDB before showing feedback.
    const currentName = $("file-label").textContent.trim() || "main.js";
    $("rename-input").value = currentName;
    $("rename-dialog").classList.remove("hidden");
    $("rename-dialog").setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => {
      $("rename-input").focus();
      $("rename-input").select();
    });
  }
  function closeRenameDialog() {
    $("rename-dialog").classList.add("hidden");
    $("rename-dialog").setAttribute("aria-hidden", "true");
  }
  async function commitRename(nameInput) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveActive();
    }
    const project = await getActiveProject();
    if (!project) return;
    const current = project.files.find(file => file.id === activeFileId);
    if (!current) return;
    const name = nameInput.trim().split(/[\\/]/).pop();
    if (!name || name.length > 100 || name === "." || name === "..") {
      showStatus("파일 이름을 확인해 주세요.", true);
      return;
    }
    if (project.files.some(file => file.id !== current.id && file.name.toLowerCase() === name.toLowerCase())) {
      showStatus("같은 이름의 파일이 이미 있습니다.", true);
      return;
    }
    current.name = name;
    project.fileName = name;
    project.updatedAt = Date.now();
    await putProject(project);
    closeRenameDialog();
    renderFiles(project);
    await refreshProjects();
    showStatus("파일 이름을 변경했습니다: " + name);
  }
  async function deleteFile() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveActive();
    }
    const project = await getActiveProject();
    if (!project || project.files.length <= 1) return;
    const current = project.files.find(file => file.id === activeFileId);
    if (!current) return;
    if (!window.confirm("'" + current.name + "' 파일을 휴지통으로 이동할까요? 휴지통에서 복구할 수 있습니다.")) return;
    project.files = project.files.filter(file => file.id !== activeFileId);
    project.trashFiles = Array.isArray(project.trashFiles) ? project.trashFiles : [];
    project.trashFiles.unshift({ ...current, deletedAt: Date.now() });
    const next = project.files[0];
    project.activeFileId = next.id;
    project.fileName = next.name;
    project.content = next.content;
    project.updatedAt = Date.now();
    await putProject(project);
    activeFileId = next.id;
    $("code-editor").value = next.content;
    $("save-state").textContent = "저장됨";
    renderFiles(project);
    await refreshProjects();
    showStatus("파일을 휴지통으로 이동했습니다. 휴지통에서 복구할 수 있습니다.");
  }
  function closeTrashDialog() {
    $("trash-dialog").classList.add("hidden");
    $("trash-dialog").setAttribute("aria-hidden", "true");
  }
  async function openTrashDialog() {
    // Show the dialog immediately on the user gesture; load IndexedDB afterward.
    const dialog = $("trash-dialog");
    const list = $("trash-list");
    list.innerHTML = '<p class="muted">휴지통을 불러오는 중…</p>';
    dialog.classList.remove("hidden");
    dialog.setAttribute("aria-hidden", "false");
    try {
      const project = await getActiveProject();
      if (!project) {
        list.innerHTML = '<p class="muted">열린 프로젝트가 없습니다.</p>';
        return;
      }
      project.trashFiles = Array.isArray(project.trashFiles) ? project.trashFiles : [];
      list.innerHTML = "";
      if (!project.trashFiles.length) {
        list.innerHTML = '<p class="muted">휴지통이 비어 있습니다.</p>';
      } else {
        for (const file of project.trashFiles) {
          const item = document.createElement("div");
          item.className = "trash-item";
          const info = document.createElement("span");
          info.textContent = file.name;
          const restore = document.createElement("button");
          restore.type = "button";
          restore.className = "secondary-button";
          restore.textContent = "복구";
          restore.addEventListener("click", () => restoreFile(file.id).catch(error => showStatus(error.message, true)));
          item.append(info, restore);
          list.appendChild(item);
        }
      }
    } catch (error) {
      list.innerHTML = '<p class="muted">휴지통을 불러오지 못했습니다: ' + escapeText(error.message) + '</p>';
      throw error;
    }
  }
  async function restoreFile(fileId) {
    const project = await getActiveProject();
    if (!project) return;
    project.trashFiles = Array.isArray(project.trashFiles) ? project.trashFiles : [];
    const file = project.trashFiles.find(item => item.id === fileId);
    if (!file) return;
    if (project.files.some(item => item.name.toLowerCase() === file.name.toLowerCase())) {
      showStatus("같은 이름의 파일이 있어 복구하지 않았습니다. 현재 파일 이름을 변경한 뒤 다시 시도해 주세요.", true);
      return;
    }
    const restored = { id: file.id, name: file.name, content: file.content };
    project.files.push(restored);
    project.trashFiles = project.trashFiles.filter(item => item.id !== fileId);
    project.updatedAt = Date.now();
    await putProject(project);
    renderFiles(project);
    await refreshProjects();
    await openTrashDialog();
    showStatus("파일을 복구했습니다: " + restored.name);
  }
  function openProjectDeleteDialog(projectId, projectName) {
    pendingDeleteProjectId = projectId;
    $("delete-project-name").textContent = projectName;
    const overlay = $("delete-project-dialog");
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
  }
  function closeProjectDeleteDialog() {
    pendingDeleteProjectId = null;
    const overlay = $("delete-project-dialog");
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
  }
  async function confirmDeleteProject() {
    const projectId = pendingDeleteProjectId;
    if (!projectId) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveActive();
    }
    const projects = await allProjects();
    const target = projects.find(project => project.id === projectId);
    if (!target) {
      closeProjectDeleteDialog();
      await refreshProjects();
      return;
    }
    await transaction("readwrite", store => store.delete(projectId));
    closeProjectDeleteDialog();
    if (activeId === projectId) {
      activeId = null;
      activeFileId = null;
      const remaining = (await allProjects()).sort((a,b) => b.updatedAt - a.updatedAt);
      if (remaining.length) {
        await openProject(remaining[0].id);
      } else {
        $("editor-view").classList.add("hidden");
        $("welcome").classList.remove("hidden");
        $("active-project-name").textContent = "프로젝트";
        $("code-editor").value = "";
        await refreshProjects();
      }
    } else {
      await refreshProjects();
    }
    showStatus("프로젝트를 삭제했습니다: " + target.name);
  }
  function openDialog() {
    $("project-name").value = "";
    const overlay = $("project-dialog");
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => $("project-name").focus());
  }
  function closeDialog() {
    const overlay = $("project-dialog");
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
  }
  async function exportProject() {
    if (!activeId) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      await saveActive();
    }
    const project = await getActiveProject();
    if (!project) return;
    const bundle = { format: "master-duo-bundle", format_version: 1, created_at: new Date().toISOString(), projects: [project] };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = project.name.replace(/[^\p{L}\p{N}-]+/gu, "_") + ".duobundle.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importProjects(file) {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) throw new Error("백업 파일은 20MB 이하만 가져올 수 있습니다.");
    const raw = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("선택한 파일을 읽지 못했습니다. 파일 앱에서 다시 선택해 주세요."));
      reader.onabort = () => reject(new Error("파일 읽기가 취소되었습니다."));
      reader.readAsText(file, "UTF-8");
    });
    if (!raw.trim()) throw new Error("선택한 파일이 비어 있습니다.");
    let bundle;
    try { bundle = JSON.parse(raw); } catch { throw new Error("JSON 백업 파일을 읽을 수 없습니다."); }
    if (!bundle || bundle.format !== "master-duo-bundle" || bundle.format_version !== 1 || !Array.isArray(bundle.projects) || bundle.projects.length < 1 || bundle.projects.length > 100) {
      throw new Error("지원하지 않는 MASTER DUO 백업 형식입니다.");
    }
    const existing = await allProjects();
    const imported = [];
    for (const item of bundle.projects) {
      if (!item || typeof item.name !== "string") throw new Error("백업 안에 올바르지 않은 프로젝트가 있습니다.");
      const name = item.name.trim().slice(0, 48);
      if (!name) throw new Error("프로젝트 이름이 올바르지 않습니다.");
      let sourceFiles;
      if (Array.isArray(item.files) && item.files.length) {
        if (item.files.length > 100) throw new Error("프로젝트당 파일은 최대 100개까지 가져올 수 있습니다.");
        sourceFiles = item.files;
      } else if (typeof item.content === "string") {
        sourceFiles = [{ name: item.fileName || "main.js", content: item.content }];
      } else {
        throw new Error("백업 안에 가져올 파일이 없습니다.");
      }
      const files = [];
      let totalSize = 0;
      for (const source of sourceFiles) {
        if (!source || typeof source.name !== "string" || typeof source.content !== "string") throw new Error("백업 안에 올바르지 않은 파일이 있습니다.");
        const fileName = source.name.trim().split(/[\\/]/).pop();
        if (!fileName || fileName.length > 100 || fileName === "." || fileName === "..") throw new Error("파일 이름이 올바르지 않습니다.");
        totalSize += source.content.length;
        if (totalSize > 5 * 1024 * 1024) throw new Error("프로젝트 코드 총 용량은 5MB 이하만 가져올 수 있습니다.");
        if (files.some(file => file.name.toLowerCase() === fileName.toLowerCase())) throw new Error("중복된 파일 이름이 있습니다: " + fileName);
        files.push(makeFile(fileName, source.content));
      }
      const active = files[0];
      imported.push({
        id: makeId(),
        name: name + (existing.some(p => p.name === name) ? " (가져옴)" : ""),
        createdAt: Date.now(), updatedAt: Date.now(),
        files, activeFileId: active.id, fileName: active.name, content: active.content
      });
    }
    for (const project of imported) await putProject(project);
    await openProject(imported[0].id);
    showImportStatus("가져오기 완료! " + imported.length + "개 프로젝트를 추가했고, 첫 프로젝트를 열었습니다.");
  }


  function updateLineNumbers() {
    const editor = $("code-editor");
    const content = $("line-number-content");
    const gutter = $("line-number-gutter");
    if (!editor || !content || !gutter) return;
    const count = Math.max(1, editor.value.split("\n").length);
    content.textContent = Array.from({length:count}, (_, index) => String(index + 1)).join("\n");
    content.style.transform = "translateY(" + (-editor.scrollTop) + "px)";
    gutter.style.height = editor.clientHeight + "px";
  }
  function updateCursorPosition() {
    const editor = $("code-editor");
    const status = $("cursor-position");
    if (!editor || !status) return;
    const position = editor.selectionStart || 0;
    const before = editor.value.slice(0, position);
    const line = before.split("\n").length;
    const lastBreak = before.lastIndexOf("\n");
    const column = position - lastBreak;
    status.textContent = "행 " + line + " · 열 " + column;
  }

  function syncLineNumberScroll() {
    const editor = $("code-editor");
    const content = $("line-number-content");
    if (editor && content) content.style.transform = "translateY(" + (-editor.scrollTop) + "px)";
  }

  function updateEditorErrorHighlight() {
    // iOS textarea와 별도 오버레이의 좌표 불일치 방지: 편집기 내부 강조는 사용하지 않습니다.
  }

  function setEditorErrorHighlight(line) {
    // 오류 강조는 코드 문맥 미리보기에서 처리합니다.
  }

  function clearEditorErrorHighlight() {
    const editor = $("code-editor");
    if (editor) delete editor.dataset.errorLine;
  }

  function hideErrorJump() {
    const button = $("error-location-jump");
    if (button) button.classList.add("hidden");
    clearEditorErrorHighlight();
    runtimeErrorLine = 0;
    runtimeErrorColumn = 0;
    runtimeErrorFileId = null;
    runtimeErrorSourceLine = "";
    const preview = $("error-line-preview");
    if (preview) preview.classList.add("hidden");
  }
  function renderErrorLinePreview(line, column, sourceLines) {
    const preview = $("error-line-preview");
    const label = $("error-line-label");
    const code = $("error-line-code");
    const editorLink = $("error-editor-link");
    if (!preview || !label || !code) return false;

    const lines = Array.isArray(sourceLines) ? sourceLines : String(sourceLines || "").split("\n");
    const first = Math.max(1, line - 2);
    const last = Math.min(lines.length, line + 2);
    label.textContent = "오류 코드 문맥 · " + line + "행 " + column + "열";
    const context = [];
    for (let number = first; number <= last; number++) {
      const marker = number === line ? "▶" : " ";
      const source = String(lines[number - 1] ?? "");
      const prefix = marker + " " + String(number).padStart(3, " ") + " │ ";
      let sourceHtml = escapeText(source);
      if (number === line && source.length) {
        const index = Math.min(Math.max(0, column - 1), source.length - 1);
        sourceHtml = escapeText(source.slice(0, index)) +
          '<mark class="error-char-highlight">' + escapeText(source[index]) + '</mark>' +
          escapeText(source.slice(index + 1));
      }
      context.push('<span class="error-context-row' + (number === line ? ' active' : '') + '">' +
        escapeText(prefix) + sourceHtml + '</span>');
    }
    code.innerHTML = context.join("");
    preview.classList.remove("hidden");
    preview.hidden = false;
    preview.style.cssText = "display:block!important;visibility:visible;position:relative;width:100%;margin-top:12px;padding:14px;border:2px solid #ffc36b;border-radius:10px;background:#211d17;color:#fff1d6;overflow:auto;";
    label.style.cssText = "display:block;margin:0 0 7px;color:#ffc36b;font-size:12px;font-weight:800;";
    code.style.cssText = "display:block;flex:1 1 auto;min-height:0;max-height:18vh;margin:0;white-space:pre;overflow:auto;font:6px/1.3 ui-monospace,monospace!important;color:#fff1d6;";
    code.querySelectorAll(".error-context-row").forEach(row => { row.style.setProperty("font-size", "6px", "important"); row.style.setProperty("line-height", "1.3", "important"); row.style.setProperty("font-family", "ui-monospace,monospace", "important"); });
    if (editorLink) {
      editorLink.hidden = false;
      editorLink.classList.remove("hidden");
      editorLink.textContent = "편집기에서 이 위치 열기";
      editorLink.style.cssText = "display:block!important;visibility:visible!important;position:relative;flex:0 0 auto;width:100%;min-height:44px;margin:12px 0 0;padding:12px 14px;border:2px solid #ffc36b;border-radius:9px;background:#493719;color:#fff0bd;font-size:14px;font-weight:900;text-align:center;cursor:pointer;touch-action:manipulation;";
    }
    return true;
  }

  function showErrorJump(line, column) {
    if (!Number.isInteger(line) || line < 1) return;
    const button = $("error-location-jump");
    if (!button) return;
    if (button.dataset.jumpBound !== "true") {
      button.dataset.jumpBound = "true";
      button.addEventListener("click", async () => {
        if (!runtimeErrorLine || !runtimeErrorFileId) return;
        try {
          if (activeFileId !== runtimeErrorFileId) await switchFile(runtimeErrorFileId);
          const editor = $("code-editor");
          const sourceLines = editor.value.split("\n");
          const targetLine = Math.min(runtimeErrorLine, sourceLines.length);
          const preview = $("error-line-preview");
          clearEditorErrorHighlight();
          renderErrorLinePreview(targetLine, runtimeErrorColumn, sourceLines);

          // iOS 화면 스크롤에 의존하지 않고 오류 문맥을 화면 상단에 고정해 보여줍니다.
          if (preview) {
            const expanded = preview.dataset.expanded !== "true";
            preview.dataset.expanded = expanded ? "true" : "false";
            if (expanded) {
              preview.style.cssText = "display:block!important;visibility:visible;position:fixed;z-index:9999;top:calc(env(safe-area-inset-top, 0px) + 66px);left:10px;right:10px;width:auto;max-height:62vh;display:flex;flex-direction:column;overflow:hidden;margin:0;padding:14px;border:2px solid #ffc36b;border-radius:12px;background:#211d17;color:#fff1d6;box-shadow:0 12px 36px #000b;";
              $("error-location-jump").textContent = "오류 코드 화면 고정 해제";
              $("runtime-pill").textContent = "오류 코드가 화면 위에 표시됩니다";
            } else {
              preview.style.cssText = "display:block!important;visibility:visible;position:relative;width:100%;margin-top:12px;padding:14px;border:2px solid #ffc36b;border-radius:10px;background:#211d17;color:#fff1d6;overflow:auto;";
              $("error-location-jump").textContent = "오류 코드 다시 화면에 고정";
              $("runtime-pill").textContent = "오류 코드 문맥 표시됨";
            }
          }
        } catch (error) {
          showStatus("오류 위치로 이동하지 못했습니다: " + error.message, true);
        }
      });
    }
    runtimeErrorLine = line;
    runtimeErrorColumn = Math.max(1, Number(column) || 1);
    runtimeErrorFileId = runtimeRunFileId;
    const sourceLines = $("code-editor").value.split("\n");
    runtimeErrorSourceLine = sourceLines[Math.min(line - 1, sourceLines.length - 1)] || "";
    button.textContent = "오류 위치로 이동 · " + line + "행 " + runtimeErrorColumn + "열";
    button.classList.remove("hidden");

    // 오류 감지 즉시 전체 오류 행을 표시해 iOS 버튼 탭 동작에 의존하지 않는다.
    if (!renderErrorLinePreview(line, runtimeErrorColumn, sourceLines)) {
      appendRuntimeOutput("오류 코드 · " + line + "행: " + (runtimeErrorSourceLine || "(빈 줄)"));
    }
  }
  function openErrorInEditor() {
    if (!runtimeErrorLine || !runtimeErrorFileId) return;
    if (activeFileId !== runtimeErrorFileId) {
      switchFile(runtimeErrorFileId).then(openErrorInEditor);
      return;
    }

    const editor = $("code-editor");
    const preview = $("error-line-preview");
    const line = Math.min(runtimeErrorLine, editor.value.split("\n").length);
    const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 27;

    // 커서나 선택 영역을 만들지 않습니다. 편집기 포커스도 해제합니다.
    editor.blur();
    if (preview) {
      preview.dataset.expanded = "false";
      preview.hidden = true;
      preview.classList.add("hidden");
      preview.style.position = "relative";
    }

    // 편집기 내부는 오류 행까지 스크롤하고, 화면은 편집기 위치로만 이동합니다.
    editor.scrollTop = Math.max(0, (line - 1) * lineHeight);
    const moveScreen = () => {
      editor.blur();
      try { editor.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" }); } catch (_) {}
      editor.scrollTop = Math.max(0, (line - 1) * lineHeight);
    };
    moveScreen();
    requestAnimationFrame(moveScreen);

    $("error-location-jump").textContent = "오류 위치로 다시 이동 · " + line + "행";
    $("runtime-pill").textContent = "편집기 화면으로 이동 · " + line + "행 (커서 없음)";
  }
  function appendRuntimeOutput(message) {
    const output = $("runtime-output");
    const next = output.textContent === "실행 결과가 여기에 표시됩니다." ? String(message) : output.textContent + "\n" + String(message);
    output.textContent = next.length > 24000 ? next.slice(-24000) : next;
  }
  function finishRuntime(status) {
    if (runtimeTimer) { clearTimeout(runtimeTimer); runtimeTimer = null; }
    if (runtimeMessageHandler) { runtimeWorker?.removeEventListener("message", runtimeMessageHandler); runtimeMessageHandler = null; }
    if (runtimeWorker) { runtimeWorker.terminate(); runtimeWorker = null; }
    if (runtimeWorkerUrl) { URL.revokeObjectURL(runtimeWorkerUrl); runtimeWorkerUrl = null; }
    if (runtimeFrame) { runtimeFrame.remove(); runtimeFrame = null; }
    $("run-code").disabled = false;
    $("stop-code").disabled = true;
    $("runtime-pill").textContent = status || (runtimeHadError ? "오류 발생" : "실행 완료");
  }
  function stopRuntime(showMessage = true) {
    runtimeRunId++;
    finishRuntime("실행 중지됨");
    if (showMessage) appendRuntimeOutput("실행을 중지했습니다.");
  }
  async function runCode() {
    if (!activeId) {
      $("runtime-pill").textContent = "프로젝트 없음";
      $("runtime-output").textContent = "먼저 프로젝트를 열어 주세요.";
      return;
    }
    $("runtime-pill").textContent = "실행 준비 중…";
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; await saveActive(); }
    const fileName = $("file-label").textContent.trim();
    if (!/\.(js|mjs|cjs)$/i.test(fileName)) {
      $("runtime-output").textContent = "현재는 .js / .mjs / .cjs 파일만 실행할 수 있습니다.";
      $("runtime-pill").textContent = "지원하지 않는 파일";
      return;
    }
    stopRuntime(false);
    const runId = ++runtimeRunId;
    runtimeHadError = false;
    runtimeErrorShown = false;
    runtimeFileName = fileName;
    runtimeRunFileId = activeFileId;
    hideErrorJump();
    $("runtime-output").textContent = "";
    $("runtime-pill").textContent = "별도 실행 스레드 준비 중…";
    $("run-code").disabled = true;
    $("stop-code").disabled = false;

    const userCode = $("code-editor").value;
    const workerSource = [
      "const send=(type,value)=>self.postMessage({duoRuntime:true,type,value});",
      "const fmt=value=>{if(typeof value==='string')return value;try{const v=JSON.stringify(value);return v===undefined?String(value):v}catch(_){return String(value)}};",
      "const bridge={};['log','info','warn','error','debug'].forEach(type=>bridge[type]=(...args)=>send(type,args.map(fmt).join(' ')));",
      "try{Object.defineProperty(self,'fetch',{value:()=>Promise.reject(new Error('외부 네트워크 접근은 실행기에서 제한됩니다.')),configurable:false});}catch(_){}",
      "try{Object.defineProperty(self,'XMLHttpRequest',{value:undefined,configurable:false});}catch(_){}",
      "try{Object.defineProperty(self,'WebSocket',{value:undefined,configurable:false});}catch(_){}",
      "try{Object.defineProperty(self,'EventSource',{value:undefined,configurable:false});}catch(_){}",
      "try{Object.defineProperty(self,'importScripts',{value:()=>{throw new Error('외부 스크립트 로드는 제한됩니다.')},configurable:false});}catch(_){}",
      "self.addEventListener('unhandledrejection',event=>{const error=event.reason;const detail={name:error&&error.name?String(error.name):'Error',message:error&&error.message?String(error.message):fmt(error),stack:error&&error.stack?String(error.stack):''};send('error',detail);});",
      "self.addEventListener('error',event=>{event.preventDefault();const error=event.error;const detail={name:error&&error.name?String(error.name):'Error',message:error&&error.message?String(error.message):String(event.message||'Worker 내부 오류'),stack:error&&error.stack?String(error.stack):[event.filename,event.lineno,event.colno].filter(Boolean).join(':')};send('error',detail);});",
      "async function __duoUserCode(console){",
      userCode,
      "}",
      "self.onmessage=()=>{Promise.resolve().then(()=>__duoUserCode(bridge)).then(()=>send('done','실행 완료')).catch(error=>{const detail={name:error&&error.name?String(error.name):'Error',message:error&&error.message?String(error.message):typeof error==='string'?error:fmt(error),stack:error&&error.stack?String(error.stack):''};send('error',detail);send('done','실행 종료');});};"
    ].join("\n");
    try {
      const blob = new Blob([workerSource], {type:"text/javascript"});
      runtimeWorkerUrl = URL.createObjectURL(blob);
      runtimeWorker = new Worker(runtimeWorkerUrl);
      runtimeMessageHandler = function(event) {
        const data = event.data;
        if (!data || data.duoRuntime !== true || runId !== runtimeRunId) return;
        if (data.type === "done") {
          if (!runtimeHadError) appendRuntimeOutput(data.value || "실행 완료");
          finishRuntime(runtimeHadError ? "오류 발생" : "실행 완료");
        } else if (data.type === "error") {
          runtimeHadError = true;
          if (!runtimeErrorShown) {
            runtimeErrorShown = true;
            const detail = data.value && typeof data.value === "object"
              ? data.value
              : { name: "Error", message: String(data.value || "실행 중 오류가 발생했습니다."), stack: "" };
            const errorName = detail.name ? String(detail.name) : "Error";
            const errorMessage = detail.message ? String(detail.message) : "실행 중 오류가 발생했습니다.";
            const errorStack = detail.stack ? String(detail.stack) : "";
            const locationMatch = errorStack.match(/(?:blob:[^\s)]+|master-duo-user-code\.js):(\d+):(\d+)/);
            const errorLine = locationMatch ? Math.max(1, Number(locationMatch[1]) - 11) : 0;
            const errorColumn = locationMatch ? Number(locationMatch[2]) : 0;
            const errorLocation = locationMatch ? "\n위치: " + errorLine + "행 " + errorColumn + "열" : "";
            if (locationMatch) showErrorJump(errorLine, errorColumn);
            appendRuntimeOutput("[ERROR] " + errorName + ": " + errorMessage
              + errorLocation
              + (errorStack && !errorStack.includes(errorMessage) ? "\n" + errorStack : "")
              + "\n파일: " + runtimeFileName + "\n상태: 실행 종료");
          }
        } else {
          appendRuntimeOutput((data.type || "log").toUpperCase() + ": " + data.value);
        }
      };
      runtimeWorker.addEventListener("message", runtimeMessageHandler);
      runtimeWorker.addEventListener("error", event => {
        if (runId !== runtimeRunId) return;
        runtimeHadError = true;
        if (!runtimeErrorShown) {
          runtimeErrorShown = true;
          const err = event.error;
          const name = err && err.name ? String(err.name) : "WorkerError";
          const message = err && err.message ? String(err.message) : (event.message ? String(event.message) : "Worker 실행 오류");
          const stack = err && err.stack ? String(err.stack) : "";
          const locationMatch = stack.match(/(?:blob:[^\s)]+|master-duo-user-code\.js):(\d+):(\d+)/);
          const errorLocation = locationMatch ? "\n위치: " + Math.max(1, Number(locationMatch[1]) - 11) + "행 " + locationMatch[2] + "열" : "";
          appendRuntimeOutput("[ERROR] " + name + ": " + message + errorLocation + (stack ? "\n" + stack : "") + "\n파일: " + runtimeFileName + "\n상태: 실행 종료");
        }
        finishRuntime("실행기 오류");
      }, {once:true});
      runtimeWorker.postMessage({});
      $("runtime-pill").textContent = "실행 중…";
      runtimeTimer = setTimeout(() => {
        if (runId === runtimeRunId) {
          appendRuntimeOutput("실행 제한 시간(10초)을 초과했습니다. 별도 실행 스레드를 종료했습니다.");
          finishRuntime("시간 초과");
        }
      }, 10000);
    } catch (error) {
      appendRuntimeOutput("실행기 오류: " + error.message);
      finishRuntime("실행기 오류");
    }
  }
  async function init() {
    const editorLink = $("error-editor-link");
    if (editorLink && editorLink.dataset.bound !== "true") {
      editorLink.dataset.bound = "true";
      editorLink.addEventListener("click", openErrorInEditor);
    }
    $("new-project").addEventListener("click", openDialog);
    $("welcome-create").addEventListener("click", openDialog);
    $("mobile-new").addEventListener("click", openDialog);
    $("mobile-projects").addEventListener("click", async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
        try { await saveActive(); } catch (error) { showStatus(error.message, true); }
      }
      $("layout").classList.add("show-projects");
      $("welcome").classList.add("hidden");
      $("editor-view").classList.add("hidden");
    });
    $("cancel-project").addEventListener("click", closeDialog);
    $("cancel-delete-project").addEventListener("click", closeProjectDeleteDialog);
    $("confirm-delete-project").addEventListener("click", () => confirmDeleteProject().catch(error => showStatus(error.message, true)));
    $("delete-project-dialog").addEventListener("click", event => {
      if (event.target === $("delete-project-dialog")) closeProjectDeleteDialog();
    });
    $("project-dialog").addEventListener("click", event => {
      if (event.target === $("project-dialog")) closeDialog();
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !$("project-dialog").classList.contains("hidden")) closeDialog();
    });
    $("cancel-rename").addEventListener("click", closeRenameDialog);
    $("open-trash").addEventListener("click", () => openTrashDialog().catch(error => showStatus(error.message, true)));
    $("close-trash").addEventListener("click", closeTrashDialog);
    $("trash-dialog").addEventListener("click", event => { if (event.target === $("trash-dialog")) closeTrashDialog(); });
    $("rename-dialog").addEventListener("click", event => {
      if (event.target === $("rename-dialog")) closeRenameDialog();
    });
    $("rename-form").addEventListener("submit", async event => {
      event.preventDefault();
      try { await commitRename($("rename-input").value); }
      catch (error) { showStatus(error.message, true); }
    });
    $("project-form").addEventListener("submit", async event => {
      event.preventDefault();
      const name = $("project-name").value.trim();
      if (!name) return;
      closeDialog();
      try { await createProject(name); } catch (error) { showStatus(error.message, true); }
    });
    $("code-editor").addEventListener("input", () => {
      updateLineNumbers();
    updateCursorPosition();
      updateCursorPosition();
      scheduleSave();
    });
    ["keyup", "click", "select", "pointerup"].forEach(type => {
      $("code-editor").addEventListener(type, updateCursorPosition);
    });
    $("code-editor").addEventListener("scroll", () => {
      syncLineNumberScroll();
      updateEditorErrorHighlight();
    }, { passive: true });
    window.addEventListener("resize", updateLineNumbers);
    updateCursorPosition();
    // Capture taps at document level so mobile browser button quirks cannot swallow the action.
    document.addEventListener("click", event => {
      const target = event.target instanceof Element ? event.target.closest("#run-code, #stop-code") : null;
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      if (target.id === "run-code") {
        $("runtime-pill").textContent = "실행 요청 접수…";
        $("runtime-output").textContent = "코드를 저장하고 실행 공간을 준비하고 있습니다.";
        runCode().catch(error => {
          appendRuntimeOutput("실행기 오류: " + error.message);
          finishRuntime("실행기 오류");
        });
      } else {
        stopRuntime(true);
      }
    }, true);
    $("add-file").addEventListener("click", () => addFile().catch(error => showStatus(error.message, true)));
    $("rename-file").addEventListener("click", openRenameDialog);
    $("delete-file").addEventListener("click", () => deleteFile().catch(error => showStatus(error.message, true)));
    $("export-project").addEventListener("click", () => exportProject().catch(error => showStatus(error.message, true)));
    $("import-file").addEventListener("change", async event => {
      const file = event.target.files && event.target.files[0];
      if (!file) {
        showImportStatus("파일이 선택되지 않았습니다. 다시 선택해 주세요.", true);
        return;
      }
      showImportStatus("파일 선택됨: " + file.name + " · 가져오는 중…");
      try {
        await importProjects(file);
      } catch (error) {
        showImportStatus("가져오기 실패: " + error.message, true);
      } finally {
        event.target.value = "";
      }
    });
    try {
      db = await openDatabase();
      showStatus("기기 내 저장소 연결됨");
      await refreshProjects();
      const projects = await allProjects();
      if (projects.length) await openProject(projects.sort((a,b) => b.updatedAt - a.updatedAt)[0].id);
    } catch (error) {
      showStatus(error.message, true);
      $("project-list").innerHTML = '<p class="muted">저장소를 사용할 수 없습니다. 브라우저 설정을 확인해 주세요.</p>';
    }

  }
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => showStatus("오프라인 캐시 등록 실패", true)));
  }
  init();
})();