export function extensionPanel(api, escape) {
  const body = document.getElementById("extensionList");
  const notice = document.getElementById("extensionNotice");
  const tabs = document.querySelectorAll("[data-ext]");
  let data, mode = "skill", target = "", loading = false;
  const option = (id, label, current) => `<option value="${escape(id)}" ${current === id ? "selected" : ""}>${escape(label)}</option>`;
  const label = t => escape(t.label + " · " + t.id);
  const includes = i => i.scope === "all" || (i.scope === "include") === i.targets.includes(target);
  const rule = i => i.enabled ? (i.approval === "owner" ? "仅 OWNER 批准" : "所有人可用") : "已停用";

  async function load(command) {
    if (loading) return;
    loading = body.inert = true;
    notice.classList.remove("error");
    notice.textContent = "正在处理…";
    try {
      data = await api("/api/extensions", command ? { method: "POST", body: JSON.stringify(command) } : {});
      render();
      notice.textContent = command ? "已保存，下一轮自动生效。" : "使用批准由 Agent 结合对话判断。只安装可信来源，新装默认仅 OWNER 私聊可用。";
    } catch (error) {
      notice.classList.add("error");
      notice.textContent = error.message;
      if (mode === "target" && data) render();
    } finally { loading = body.inert = false; }
  }

  function render() {
    for (const tab of tabs) tab.setAttribute("aria-pressed", String(tab.dataset.ext === mode));
    if (mode === "target") {
      if (!data.targets.some(t => t.id === target)) target = data.targets[0]?.id || "";
      body.innerHTML = `<label>会话<select id="extTarget">${data.targets.map(t => option(t.id, t.label + " · " + t.id, target)).join("")}</select></label>` +
        (data.items.map((i, index) => `<label><input type="checkbox" data-toggle="${index}" ${target && i.enabled && includes(i) ? "checked" : ""} ${target && i.enabled ? "" : "disabled"}>${escape(i.kind + " · " + i.name + " · " + rule(i))}</label>`).join("") || "暂无已安装扩展。");
      return;
    }
    const items = data.items.filter(i => i.kind === mode);
    const source = `<label>从本机导入<select name="preset"><option value="">自定义来源</option>${data.available.filter(i => i.kind === mode).map(i => option(i.source, i.source)).join("")}</select></label>
      <label>来源<textarea rows="2" name="source" autocomplete="off" spellcheck="false" placeholder="网关主机绝对路径、ZIP 路径、GitHub 地址或 MCP JSON"></textarea></label>`;
    body.innerHTML = `<details class="session-details" ${items.length ? "" : "open"}><summary>安装扩展</summary>
      <form autocomplete="off"><label>名称<input name="name" placeholder="可从来源推断"></label>${source}
      <button class="button primary" value="install">安装</button></form></details>
      <p class="field-note">${escape(data.root)}</p>` +
      items.map(i => `<details class="session-details"><summary>${escape(i.name)} <span>${rule(i)}</span></summary>
        <form data-item="${data.items.indexOf(i)}" autocomplete="off">
          <p class="field-note">${escape(i.detail)}</p>
          <label><input name="enabled" type="checkbox" ${i.enabled ? "checked" : ""}>全局启用</label>
          <label>使用权限<select name="approval">${option("owner","仅 OWNER 批准",i.approval)}${option("everyone","所有人可用",i.approval)}</select></label>
          <label>会话范围<select name="scope">${option("all","全部会话",i.scope)}${option("include","仅指定会话",i.scope)}${option("exclude","屏蔽指定会话",i.scope)}</select></label>
          <div class="ext-choices" ${i.scope === "all" ? "hidden" : ""}>${data.targets.map(t => `<label><input name="target" type="checkbox" value="${escape(t.id)}" ${i.targets.includes(t.id) ? "checked" : ""}>${label(t)}</label>`).join("")}</div>
          <div class="ext-actions"><button class="button primary" value="save">保存</button><button class="button ghost" value="reload">重新加载</button><button class="button ghost ext-remove" value="remove">删除扩展</button></div>
          <details><summary>更新来源</summary>${source}<button class="button ghost" value="update">更新并保留授权</button></details>
        </form></details>`).join("");
  }

  body.addEventListener("change", ({ target: input }) => {
    if (input.name === "preset") input.form.elements.source.value = input.value;
    if (input.name === "scope") {
      input.form.querySelector(".ext-choices").hidden = input.value === "all";
      for (const box of input.form.querySelectorAll("[name=target]")) box.checked = false;
    }
    if (input.id === "extTarget") { target = input.value; render(); }
    if (input.dataset.toggle != null) {
      const i = data.items[input.dataset.toggle];
      const scope = i.scope === "all" ? "exclude" : i.scope;
      const ids = new Set(i.scope === "all" ? [] : i.targets);
      if (input.checked === (scope === "include")) ids.add(target); else ids.delete(target);
      load({ ...i, action: "save", scope, targets: [...ids] });
    }
  });
  body.addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target, action = event.submitter?.value || (form.dataset.item ? "save" : "install");
    const i = data.items[form.dataset.item];
    if (action === "remove" && !window.confirm(`删除「${i.name}」的网关副本和所有会话授权？原始来源将保留。`)) return;
    const values = new FormData(form);
    const command = { action, kind: mode, name: i?.name || String(values.get("name") || "").trim(), revision: i?.revision };
    if (action === "save") Object.assign(command, { enabled: values.has("enabled"), approval: values.get("approval"), scope: values.get("scope"), targets: values.getAll("target") });
    if (["install","update"].includes(action)) command.source = values.get("source");
    load(command);
  });
  for (const tab of tabs) tab.addEventListener("click", () => { if (!loading && data) { mode = tab.dataset.ext; render(); } });
  document.getElementById("refreshExtensions").addEventListener("click", () => load());
  return { open(id) { if (id) { target = id; mode = "target"; } load(); } };
}
