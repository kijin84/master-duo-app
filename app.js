(() => {
  "use strict";
  const DB_NAME = "master-duo-local";
  const DB_VERSION = 1;
  const STORE = "projects";
  const $ = (id) => document.getElementById(id);
  let db;
  let activeId = null;
  let saveTimer = null;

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

  function makeId() {
    return "p-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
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
    for (const project of projects) {
      const button = document.createElement("button");
      button.className = "project-item" + (project.id === activeId ? " active" : "");
      button.innerHTML = escapeText(project.name) + '<small>최근 수정 · ' + new Date(project.updatedAt).toLocaleDateString("ko-KR") + '</small>';
      button.addEventListener("click", () => openProject(project.id));
      list.appendChild(button);
    }
  }
  async function createProject(name) {
    const project = { id: makeId(), name: name.trim(), createdAt: Date.now(), updatedAt: Date.now(), fileName: "main.js", content: "// " + name.trim() + "\n// MASTER DUO 2.0\n" };
    await putProject(project);
    await openProject(project.id);
  }
  async function openProject(id) {
    const project = (await allProjects()).find(item => item.id === id);
    if (!project) return;
    activeId = id;
    $("welcome").classList.add("hidden");
    $("editor-view").classList.remove("hidden");
    $("active-project-name").textContent = project.name;
    $("file-label").textContent = project.fileName;
    $("code-editor").value = project.content;
    $("save-state").textContent = "저장됨";
    await refreshProjects();
  }
  async function saveActive() {
    if (!activeId) return;
    const projects = await allProjects();
    const project = projects.find(item => item.id === activeId);
    if (!project) return;
    project.content = $("code-editor").value;
    project.updatedAt = Date.now();
    await putProject(project);
    $("save-state").textContent = "저장됨";
    await refreshProjects();
  }
  function scheduleSave() {
    $("save-state").textContent = "저장 중…";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveActive().catch(error => {
      $("save-state").textContent = "저장 실패";
      showStatus(error.message, true);
    }), 350);
  }
  function openDialog() {
    $("project-name").value = "";
    $("project-dialog").showModal();
    $("project-name").focus();
  }
  async function exportProject() {
    if (!activeId) return;
    const projects = await allProjects();
    const project = projects.find(item => item.id === activeId);
    if (!project) return;
    const bundle = { format: "master-duo-bundle", format_version: 1, created_at: new Date().toISOString(), projects: [project] };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = project.name.replace(/[^\p{L}\p{N}-]+/gu, "_") + ".duobundle.json";
    anchor.click();
    URL.revokeObjectURL(url);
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
      if (!item || typeof item.name !== "string" || typeof item.content !== "string") throw new Error("백업 안에 올바르지 않은 프로젝트가 있습니다.");
      const name = item.name.trim().slice(0, 48);
      if (!name || item.content.length > 5 * 1024 * 1024) throw new Error("프로젝트 이름 또는 코드 크기가 올바르지 않습니다.");
      const fileName = typeof item.fileName === "string" ? item.fileName.split(/[\\\\/]/).pop().slice(0, 100) : "main.js";
      imported.push({
        id: makeId(),
        name: name + (existing.some(p => p.name === name) ? " (가져옴)" : ""),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        fileName: fileName || "main.js",
        content: item.content
      });
    }
    for (const project of imported) await putProject(project);
    await openProject(imported[0].id);
    showImportStatus("가져오기 완료! " + imported.length + "개 프로젝트를 추가했고, 첫 프로젝트를 열었습니다.");
  }

  async function init() {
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
    $("new-project").addEventListener("click", openDialog);
    $("welcome-create").addEventListener("click", openDialog);
    $("mobile-new").addEventListener("click", openDialog);
    $("mobile-projects").addEventListener("click", () => { $("welcome").classList.remove("hidden"); $("editor-view").classList.add("hidden"); });
    $("project-form").addEventListener("submit", async event => {
      if (event.submitter && event.submitter.value === "cancel") return;
      event.preventDefault();
      const name = $("project-name").value.trim();
      if (!name) return;
      $("project-dialog").close();
      try { await createProject(name); } catch (error) { showStatus(error.message, true); }
    });
    $("code-editor").addEventListener("input", scheduleSave);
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
  }
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => showStatus("오프라인 캐시 등록 실패", true)));
  }
  init();
})();