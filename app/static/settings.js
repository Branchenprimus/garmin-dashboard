// Settings dialog and first-run wizard. All state lives in LaufApp (app.js) / localStorage.
(function () {
  "use strict";

  const app = window.LaufApp;
  if (!app) return;
  const $ = (id) => document.getElementById(id);
  const time = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  const clock = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });

  const everywhere = window.Account ? "auf allen Geräten " : "in diesem Browser ";

  function setMsg(node, text, kind) {
    node.textContent = text || "";
    node.classList.toggle("setting__msg--error", kind === "error");
    node.classList.toggle("setting__msg--ok", kind === "ok");
  }

  // Close on the × button, a click on the backdrop, or Escape (native).
  function wireDialog(dialog) {
    dialog.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dialog.close()));
    dialog.addEventListener("click", (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
    });
  }

  // ---------------- Settings ----------------

  const s = {
    view: $("settings"),
    keyState: $("key-state"),
    keyForm: $("key-form"),
    keyInput: $("key-input"),
    keySave: $("key-save"),
    keyMsg: $("key-msg"),
    keyActions: $("key-actions"),
    keyChange: $("key-change"),
    keyRemove: $("key-remove"),
    keyAdd: $("key-add"),
    keyAlias: $("key-alias"),
    aliasRow: $("alias-row"),
    accounts: $("accounts"),
    autoSync: $("auto-sync"),
    interval: $("interval"),
    intervalRow: $("interval-row"),
    syncNowRow: $("sync-now-row"),
    syncNow: $("sync-now"),
    syncState: $("sync-state"),
    garminZones: $("garmin-zones"),
    maxHrRow: $("max-hr-row"),
    maxHr: $("max-hr"),
    zonesHint: $("zones-hint"),
    zonesTable: $("zones-table"),
    garminMax: $("garmin-max"),
    gap: $("gap"),
    gapSwitch: $("gap-switch"),
    gapHint: $("gap-hint"),
    prognose: $("prognose-source"),
    prognoseHint: $("prognose-hint"),
    prognoseInfo: $("prognose-info"),
    prognoseInfoBtn: $("prognose-info-btn"),
    units: $("units"),
    timeline: $("timeline"),
    gridLines: $("grid-lines"),
  };

  s.interval.replaceChildren(...Local.INTERVALS.map((min) => {
    const o = document.createElement("option");
    o.value = String(min);
    o.textContent = min < 60 ? `${min} Minuten` : min === 60 ? "1 Stunde" : `${min / 60} Stunden`;
    return o;
  }));

  // Key form: null (closed), "change" (new key for the active account) or "add" (another account).
  let keyMode = null;

  function renderZones() {
    const zones = app.currentZones();
    const body = s.zonesTable.tBodies[0];
    if (!zones) {
      s.zonesTable.hidden = true;
      s.zonesHint.textContent = app.settings.garminZones
        ? "Noch keine Zonen von Garmin – sie kommen mit dem nächsten Sync. Bis dahin: 10-bpm-Bänder."
        : "Maximale HF eingeben, dann werden die Zonen berechnet (Garmin-Standard: 50/60/70/80/90 % der max. HF).";
      return;
    }
    s.zonesHint.textContent = app.settings.garminZones
      ? `Persönliche ${app.sport === "bike" ? "Rad" : app.sport === "swim" ? "Schwimm" : "Lauf"}zonen aus Garmin Connect (gilt für die gewählte Sportart).`
      : "Berechnet als % der maximalen HF (Garmin-Standard), für alle Sportarten gleich. Das Diagramm übernimmt sie sofort.";
    const max = zones.max || null;
    body.replaceChildren(...zones.floors.map((lo, i) => {
      const tr = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      const swatch = document.createElement("span");
      swatch.className = "zones__swatch";
      swatch.style.background = `var(--hr-ramp-${i + 1})`; // follows the theme
      name.append(swatch, `Z${i + 1}`);
      const bpm = document.createElement("td");
      bpm.textContent = i < 4 ? `${lo}–${zones.floors[i + 1] - 1}` : max ? `${lo}–${max}` : `≥ ${lo}`;
      const pct = document.createElement("td");
      pct.textContent = max ? `${Math.round((lo / max) * 100)} %` : "–";
      tr.append(name, bpm, pct);
      return tr;
    }));
    s.zonesTable.hidden = false;
  }

  function renderSettings() {
    if (!Panel.isOpen("settings")) return;
    const hasKey = Boolean(app.key);
    const accounts = app.accounts;
    const several = accounts.length > 1;
    const active = accounts.find((a) => a.active);
    s.keyState.textContent = !hasKey
      ? "Nicht verbunden – es werden Demodaten angezeigt."
      : several
        ? `${accounts.length} Schlüssel · angezeigt: ${active ? active.alias : ""}`
        : `Verbunden · Schlüssel endet auf ${app.keyHint().slice(1)}`;
    s.keyState.classList.toggle("setting__state--ok", hasKey);
    renderUnits();
    renderAccounts(accounts);
    const mode = hasKey ? keyMode : "add";
    s.keyForm.hidden = !mode;
    s.aliasRow.hidden = mode !== "add";
    s.keySave.textContent = mode === "add" && hasKey ? "Prüfen und hinzufügen" : "Prüfen und speichern";
    s.keyChange.hidden = !hasKey || Boolean(keyMode);
    s.keyAdd.hidden = !hasKey || Boolean(keyMode);
    s.keyChange.textContent = several && active ? `Schlüssel von „${active.alias}“ ändern` : "Schlüssel ändern";
    // With several accounts each row has its own remove button.
    s.keyRemove.hidden = !hasKey || several;
    s.keyActions.hidden = !hasKey;

    const st = app.settings;
    s.autoSync.checked = st.autoSync;
    s.interval.value = String(st.intervalMin);
    s.intervalRow.hidden = !st.autoSync;
    s.syncNowRow.hidden = st.autoSync;
    s.syncNow.disabled = !hasKey || app.syncBusy || app.loading;
    s.syncNow.textContent = app.syncing ? "Synchronisiere …" : app.syncBusy ? "Anderes Konto synchronisiert …" : "Jetzt synchronisieren";
    const d = app.data;
    let line = "";
    if (!hasKey) line = "Synchronisierung startet, sobald ein Schlüssel hinterlegt ist.";
    else if (app.syncing) line = "Synchronisierung läuft …";
    else if (d.lastError) line = `Letzter Versuch fehlgeschlagen: ${d.lastError}`;
    else if (d.lastSuccess) {
      line = `Zuletzt synchronisiert: ${time.format(d.lastSuccess)} · ${d.runs.length} Aktivitäten gespeichert.`;
      if (st.autoSync) line += ` Nächster Sync etwa ${clock.format(Math.max(Date.now(), d.lastAttempt + st.intervalMin * 60000))}, solange die Seite offen ist.`;
    }
    s.syncState.textContent = line;
    s.syncState.classList.toggle("setting__msg--error", Boolean(hasKey && d.lastError && !app.syncing));

    s.garminZones.checked = st.garminZones;
    // Auto zones: show the max HR Garmin uses for them (per sport).
    const zones = app.currentZones();
    s.garminMax.hidden = !(st.garminZones && zones && zones.max);
    s.garminMax.textContent = s.garminMax.hidden ? "" : `max. HF ${zones.max} bpm laut Garmin (${app.sportLabel})`;
    s.maxHrRow.hidden = st.garminZones;
    if (document.activeElement !== s.maxHr) s.maxHr.value = st.maxHr ? String(st.maxHr) : "";
    renderZones();
    renderGap();
    renderPrognose();
  }

  // Race prediction source: Garmin (run predictions, cycling FTP) or always the own model.
  function renderPrognose() {
    const src = app.settings.prognose;
    for (const b of s.prognose.querySelectorAll("[data-source]")) b.setAttribute("aria-pressed", String(b.dataset.source === src));
    const input = app.prognoseInput();
    let state = "";
    if (src === "garmin" && input && !input.demo) {
      state = input.garminAvailable ? " Garmin liefert Prognosen für diesen Schlüssel."
        : input.garminChecked ? " Garmin liefert für diesen Schlüssel keine Prognosen, es rechnet das eigene Modell." : " Garmin-Prognosen werden nach dem nächsten Sync geladen.";
    }
    s.prognoseHint.textContent = src === "garmin"
      ? `Laufen (5 km bis Marathon) von Garmin; Rad, Schwimmen und Triathlon aus dem eigenen Modell mit Garmins FTP und Laufprognose.${state} Zu sehen in „Entwicklung“.`
      : "Alle Disziplinen aus dem eigenen Modell, kalibriert mit den eigenen Wettkämpfen. Zu sehen in „Entwicklung“.";
  }

  // GAP exists for running only (Garmin has no grade adjusted speed for bike or swim).
  function renderGap() {
    const run = app.sport === "run";
    s.gap.checked = app.settings.gap;
    s.gap.disabled = !run;
    s.gapSwitch.classList.toggle("is-disabled", !run);
    s.gapHint.textContent = run
      ? (app.settings.gap
        ? "Garmins höhenbereinigte Pace: Bergauf-Läufe zählen schneller, bergab langsamer, so sind hügelige und flache Läufe vergleichbar. Gilt für Diagramm, Cluster, Entwicklung und Export."
        : "Echte Pace, wie gelaufen. Hügelige Läufe wirken dadurch langsamer.")
      : `Nur beim Laufen: Garmin liefert keine höhenbereinigten Werte für ${app.sportLabel}.`;
  }

  // One row per account: radio shows/switches, the alias is editable in place, remove at the end.
  // Rebuilt only when the list changes, so typing in an alias field keeps its focus.
  let accountsSig = "";
  function renderAccounts(accounts) {
    // Always the name field (also with one key); radio and ✕ only with several.
    s.accounts.hidden = accounts.length < 1;
    s.accounts.classList.toggle("is-single", accounts.length === 1);
    $("accounts-label").hidden = accounts.length < 1;
    const sig = accounts.map((a) => `${a.id}:${a.alias}:${a.hint}:${a.active}`).join("|");
    if (sig === accountsSig || s.accounts.contains(document.activeElement)) return;
    accountsSig = sig;
    s.accounts.replaceChildren(...accounts.map((a) => {
      const li = document.createElement("li");
      li.className = `account${a.active ? " is-active" : ""}`;
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "account";
      radio.checked = a.active;
      radio.setAttribute("aria-label", `${a.alias} anzeigen`);
      radio.addEventListener("change", () => { if (radio.checked) app.switchAccount(a.id); });
      const alias = document.createElement("input");
      alias.className = "input";
      alias.type = "text";
      alias.maxLength = Local.ALIAS_MAX;
      alias.value = a.alias;
      alias.setAttribute("aria-label", "Name");
      const commit = () => {
        if (alias.value.trim() && alias.value.trim() !== a.alias) app.renameAccount(a.id, alias.value);
        else alias.value = a.alias;
      };
      alias.addEventListener("change", commit);
      alias.addEventListener("keydown", (e) => { if (e.key === "Enter") alias.blur(); });
      alias.addEventListener("blur", () => { accountsSig = ""; renderSettings(); });
      const hint = document.createElement("span");
      hint.className = "account__hint";
      hint.textContent = a.hint;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "button button--danger account__remove";
      remove.textContent = "✕";
      remove.title = "Schlüssel und lokale Daten entfernen";
      remove.setAttribute("aria-label", `${a.alias} entfernen`);
      remove.addEventListener("click", () => {
        if (!window.confirm(`Schlüssel „${a.alias}“ und seine lokal gespeicherten Aktivitäten ${everywhere}löschen?`)) return;
        app.removeAccount(a.id);
      });
      li.append(radio, alias, hint, remove);
      return li;
    }));
  }

  async function saveKey() {
    let key = s.keyInput.value.trim();
    if (!key) { setMsg(s.keyMsg, "Bitte einen Schlüssel einfügen.", "error"); return; }
    const adding = !app.key || keyMode === "add";
    s.keySave.disabled = true;
    setMsg(s.keyMsg, "Prüfe bei Garmin …");
    try {
      key = await app.checkKey(key);
      if (adding) app.addAccount(key, s.keyAlias.value);
      else app.setKey(key);
      s.keyInput.value = "";
      s.keyAlias.value = "";
      keyMode = null;
      setMsg(s.keyMsg, "");
      app.syncNow();
    } catch (e) {
      setMsg(s.keyMsg, e.message, "error");
    } finally {
      s.keySave.disabled = false;
      renderSettings();
    }
  }

  s.keySave.addEventListener("click", saveKey);
  s.keyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") saveKey(); });
  s.keyChange.addEventListener("click", () => {
    keyMode = "change";
    renderSettings();
    s.keyInput.focus();
  });
  s.keyAdd.addEventListener("click", () => {
    keyMode = "add";
    renderSettings();
    s.keyAlias.focus();
  });
  s.keyAlias.addEventListener("keydown", (e) => { if (e.key === "Enter") s.keyInput.focus(); });
  s.keyRemove.addEventListener("click", () => {
    if (!window.confirm(`Schlüssel und alle lokal gespeicherten Aktivitäten ${everywhere}löschen?`)) return;
    keyMode = null;
    app.removeKey();
  });
  // Time units: the last one switched on stays on (disabled), so there is always a zoom step.
  function renderUnits() {
    s.timeline.checked = app.settings.timeline !== false;
    s.gridLines.checked = app.settings.gridLines === true;
    const units = app.settings.units;
    const onCount = Object.values(units).filter(Boolean).length;
    for (const input of s.units.querySelectorAll("[data-unit]")) {
      input.checked = units[input.dataset.unit] !== false;
      input.disabled = input.checked && onCount === 1;
      input.closest(".switch").classList.toggle("is-disabled", input.disabled);
      input.closest(".switch").title = input.disabled ? "Mindestens eine Zeiteinheit bleibt an" : "";
    }
  }
  s.units.addEventListener("change", (e) => {
    const input = e.target.closest("[data-unit]");
    if (!input) return;
    app.saveSettings({ units: Object.assign({}, app.settings.units, { [input.dataset.unit]: input.checked }) });
  });
  s.timeline.addEventListener("change", () => app.saveSettings({ timeline: s.timeline.checked }));
  s.gridLines.addEventListener("change", () => app.saveSettings({ gridLines: s.gridLines.checked }));
  s.gap.addEventListener("change", () => app.saveSettings({ gap: s.gap.checked }));
  s.prognose.addEventListener("click", (e) => {
    const b = e.target.closest("[data-source]");
    if (b) app.saveSettings({ prognose: b.dataset.source });
  });
  // "i" next to the switch: how the own model works. Click toggles; outside / Esc closes.
  const showPrognoseInfo = (open) => {
    s.prognoseInfo.hidden = !open;
    s.prognoseInfoBtn.setAttribute("aria-expanded", String(open));
  };
  s.prognoseInfoBtn.addEventListener("click", () => showPrognoseInfo(s.prognoseInfo.hidden));
  document.addEventListener("pointerdown", (e) => {
    if (!s.prognoseInfo.hidden && !s.prognoseInfo.contains(e.target) && e.target !== s.prognoseInfoBtn) showPrognoseInfo(false);
  });
  s.prognoseInfo.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); showPrognoseInfo(false); s.prognoseInfoBtn.focus(); } });
  s.prognoseInfoBtn.addEventListener("keydown", (e) => { if (e.key === "Escape" && !s.prognoseInfo.hidden) { e.stopPropagation(); showPrognoseInfo(false); } });
  app.onView(() => { if (Panel.isOpen("settings")) renderGap(); }); // sport switch
  s.autoSync.addEventListener("change", () => app.saveSettings({ autoSync: s.autoSync.checked }));
  s.interval.addEventListener("change", () => app.saveSettings({ intervalMin: Number(s.interval.value) }));
  s.syncNow.addEventListener("click", () => app.syncNow());
  s.garminZones.addEventListener("change", () => {
    app.saveSettings({ garminZones: s.garminZones.checked });
    if (!s.garminZones.checked && !app.settings.maxHr) s.maxHr.focus();
  });
  let maxHrTimer = 0;
  s.maxHr.addEventListener("input", () => {
    clearTimeout(maxHrTimer);
    maxHrTimer = setTimeout(() => {
      const value = Local.validMaxHr(s.maxHr.value);
      s.maxHr.setAttribute("aria-invalid", String(Boolean(s.maxHr.value) && !value));
      if (value !== app.settings.maxHr && (value || !s.maxHr.value)) app.saveSettings({ maxHr: value });
    }, 250);
  });
  s.maxHr.addEventListener("blur", renderSettings);
  Panel.onClose("settings", () => {
    keyMode = null;
    s.keyInput.value = "";
    s.keyAlias.value = "";
    setMsg(s.keyMsg, "");
  });

  // Theme picker: one radio per theme; each option previews its own palette via data-theme.
  function buildThemes() {
    const box = $("themes");
    if (!box || !window.Theme) return;
    box.replaceChildren(...Theme.list.map((t) => {
      const opt = document.createElement("label");
      opt.className = "theme-opt";
      opt.dataset.theme = t.id;
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "theme";
      input.value = t.id;
      input.checked = t.id === Theme.current;
      input.addEventListener("change", () => { if (input.checked) Theme.set(t.id); });
      const preview = document.createElement("span");
      preview.className = "theme-opt__preview";
      preview.setAttribute("aria-hidden", "true");
      const bar = document.createElement("span");
      bar.className = "theme-opt__bar";
      const ramp = document.createElement("span");
      ramp.className = "theme-opt__ramp";
      for (let i = 0; i < 5; i++) ramp.append(document.createElement("span"));
      preview.append(bar, ramp);
      const name = document.createElement("span");
      name.className = "theme-opt__name";
      const kind = document.createElement("span");
      kind.className = "theme-opt__kind";
      kind.textContent = t.kind;
      name.append(t.label, kind);
      opt.append(input, preview, name);
      return opt;
    }));
  }
  buildThemes();

  Panel.onOpen("settings", renderSettings);
  app.openSettings = () => Panel.open("settings");
  $("open-settings").addEventListener("click", () => Panel.toggle("settings"));

  // ---------------- Wizard ----------------

  const w = {
    dialog: $("wizard"),
    key: $("wizard-key"),
    alias: $("wizard-alias"),
    check: $("wizard-check"),
    msg: $("wizard-msg"),
    progress: $("wizard-progress"),
    done: $("wizard-done"),
  };
  wireDialog(w.dialog);

  function step(n) {
    w.dialog.querySelectorAll("[data-panel]").forEach((p) => { p.hidden = p.dataset.panel !== String(n); });
    w.dialog.querySelectorAll("[data-step]").forEach((li) => {
      const k = Number(li.dataset.step);
      li.classList.toggle("is-current", k === n);
      const done = k < n; // step 0 (Garmin account) is always done: the bar never starts empty
      li.classList.toggle("is-done", done);
      if (k === n) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
      let note = li.querySelector("span");
      if (done && !note) { note = document.createElement("span"); note.textContent = " (erledigt)"; li.append(note); }
      else if (!done && note) note.remove();
    });
  }

  async function wizardCheck() {
    let key = w.key.value.trim();
    if (!key) { setMsg(w.msg, "Bitte den Schlüssel aus Garmin Connect einfügen.", "error"); return; }
    w.check.disabled = true;
    setMsg(w.msg, "Prüfe bei Garmin …");
    try {
      key = await app.checkKey(key);
    } catch (e) {
      setMsg(w.msg, e.message, "error");
      w.check.disabled = false;
      return;
    }
    w.check.disabled = false;
    app.setKey(key, w.alias.value);
    w.key.value = "";
    w.alias.value = "";
    setMsg(w.msg, "");
    step(2);
    w.progress.textContent = "Lade deine Aktivitäten von Garmin …";
    const result = await app.syncNow();
    if (result.ok) {
      w.done.textContent = `Fertig: ${result.runs} Aktivitäten geladen.`;
      step(3);
      $("wizard-finish").focus();
    } else {
      // Key is valid but the first sync failed (e.g. rate limit): the page retries on its own.
      w.done.textContent = `Schlüssel gespeichert, aber der erste Sync ist fehlgeschlagen: ${result.error || "unbekannter Fehler"}. Die Seite versucht es automatisch erneut.`;
      step(3);
    }
  }

  w.check.addEventListener("click", wizardCheck);
  w.key.addEventListener("keydown", (e) => { if (e.key === "Enter") wizardCheck(); });
  $("wizard-demo").addEventListener("click", () => {
    Local.save("wizardSkipped", true);
    w.dialog.close();
  });
  $("wizard-finish").addEventListener("click", () => w.dialog.close());
  // Closing without a key counts as "later": don't reopen on every visit; the badge offers setup.
  w.dialog.addEventListener("close", () => { if (!app.key) Local.save("wizardSkipped", true); });

  app.openWizard = () => {
    step(1);
    setMsg(w.msg, "");
    if (!w.dialog.open) w.dialog.showModal();
    w.key.focus();
  };

  app.onChange(renderSettings);

  // ---------------- Konto (only when signed in) ----------------

  if (window.Account) {
    const state = $("account-state");
    const renderAccount = () => {
      state.textContent = Account.error ? `Änderungen noch nicht im Konto gespeichert: ${Account.error}` : `Angemeldet als ${Account.email}`;
      state.classList.toggle("setting__msg--error", Boolean(Account.error));
      state.classList.toggle("setting__state--ok", !Account.error);
    };
    $("account-section").hidden = false;
    $("account-delete").addEventListener("click", async () => {
      if (!window.confirm("Alle Garmin-Schlüssel und Einstellungen aus deinem Konto löschen, dazu die Aktivitäten in diesem Browser? Deine Daten bei Garmin bleiben.")) return;
      try {
        await Account.remove();
      } catch (e) {
        setMsg($("account-msg"), `Nicht gelöscht: ${e.message}`, "error");
      }
    });
    document.querySelectorAll("[data-signed-in]").forEach((n) => { n.textContent = n.dataset.signedIn; });
    Account.onChange(renderAccount);
    renderAccount();
  }

  // ---------------- Körperdaten (Körper tab) ----------------

  const b = {
    state: $("body-state"), form: $("body-form"), url: $("body-url"), token: $("body-token"), save: $("body-save"),
    msg: $("body-msg"), actions: $("body-actions"), refresh: $("body-refresh"), change: $("body-change"), remove: $("body-remove"),
  };
  let bodyEditing = false;

  function renderBody() {
    if (!b.state) return;
    const st = app.body;
    const open = !st.configured || bodyEditing;
    b.form.hidden = !open;
    b.actions.hidden = !st.configured || bodyEditing;
    if (!st.configured) {
      b.state.textContent = "Nicht eingerichtet: der Tab „Körper“ erscheint, sobald eine Quelle Daten liefert.";
    } else if (st.loading) {
      b.state.textContent = `Lade von ${new URL(st.url).host} …`;
    } else if (st.error) {
      b.state.textContent = `Fehler: ${st.error}${st.days ? ` (zeige ${st.days} gespeicherte Tage)` : ""}`;
    } else {
      b.state.textContent = `${st.days} ${st.days === 1 ? "Tag" : "Tage"} von ${new URL(st.url).host}${st.at ? `, geladen ${clock.format(st.at)}` : ""}`;
    }
    b.state.classList.toggle("setting__msg--error", Boolean(st.configured && st.error));
  }

  if (b.state) {
    b.save.addEventListener("click", () => {
      const ok = app.setBodySource({ url: b.url.value, token: b.token.value });
      if (!ok) {
        setMsg(b.msg, "Adresse (https://…) und Token angeben.", "error");
        return;
      }
      setMsg(b.msg, "");
      b.token.value = "";
      bodyEditing = false;
      renderBody();
    });
    b.token.addEventListener("keydown", (e) => { if (e.key === "Enter") b.save.click(); });
    b.refresh.addEventListener("click", () => { app.refreshBody(); renderBody(); });
    b.change.addEventListener("click", () => {
      bodyEditing = true;
      b.url.value = app.body.url;
      b.token.value = "";
      renderBody();
      b.token.focus();
    });
    b.remove.addEventListener("click", () => {
      app.setBodySource(null);
      bodyEditing = false;
      b.url.value = "";
      renderBody();
    });
    app.onChange(renderBody);
    renderBody();
  }
})();
