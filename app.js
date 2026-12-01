/* ===== Dominio: sin acceso al DOM ===== */
const MEM = 16 * 1024 * 1024,
  KB = 1024;
const hex = (n) => "0x" + n.toString(16).toUpperCase().padStart(6, "0");
const fmt = (n) =>
  n >= 1048576
    ? +(n / 1048576).toFixed(2) + " MiB"
    : +(n / 1024).toFixed(2) + " KiB";
class Process {
  // Programa con segmentos y parámetros de CPU
  static n = 0;
  constructor(name, segs, at, bt) {
    this.pid = ++Process.n;
    this.name = name;
    this.segs = segs;
    this.at = at;
    this.bt = bt;
    this.state = "nuevo";
    this.reason = "";
    this.segTable = [];
    this.pageTable = [];
  }
  get size() {
    return this.segs.reduce((a, s) => a + s.size, 0);
  }
  get hue() {
    return (this.pid * 67) % 360;
  }
}
class MemoryManager {
  constructor() {
    this.config("seg", "ff", 4096);
  }
  config(mode, algo, fs, os = 0) {
    this.mode = mode;
    this.algo = algo;
    this.fs = fs;
    this.os = mode === "pag" ? Math.ceil(os / fs) * fs : os;
    this.blocks = [];
    this.frames = new Int32Array(MEM / fs);
    if (mode === "pag")
      for (let i = 0; i < this.os / fs; i++) this.frames[i] = -1;
  } // os: bytes reservados al SO desde 0x000000 (en paginación, marcos completos)
  holes() {
    const b = [...this.blocks].sort((x, y) => x.start - y.start),
      h = [];
    let p = this.os;
    for (const k of b) {
      if (k.start > p) h.push({ start: p, size: k.start - p });
      p = k.start + k.size;
    }
    if (p < MEM) h.push({ start: p, size: MEM - p });
    return h;
  }
  pick(h, need) {
    const c = h.filter((x) => x.size >= need);
    if (!c.length) return null;
    if (this.algo === "ff") return c[0];
    return c.reduce((a, x) =>
      (this.algo === "bf" ? x.size < a.size : x.size > a.size) ? x : a,
    );
  }
  load(p) {
    if (this.mode === "seg") {
      const add = [];
      for (let i = 0; i < p.segs.length; i++) {
        const h = this.pick(this.holes(), p.segs[i].size);
        if (!h) {
          this.blocks = this.blocks.filter((b) => !add.includes(b));
          const hs = this.holes(),
            fr = hs.reduce((a, x) => a + x.size, 0),
            big = Math.max(0, ...hs.map((x) => x.size));
          return {
            ok: false,
            msg: `${fr >= p.size ? "Fragmentación externa: hay " + fmt(fr) + " libres pero no contiguos" : "Memoria insuficiente: libres " + fmt(fr)}; mayor hueco ${fmt(big)}; el segmento ${p.segs[i].name} pide ${fmt(p.segs[i].size)}`,
          };
        }
        const b = {
          start: h.start,
          size: p.segs[i].size,
          pid: p.pid,
          seg: i,
        };
        this.blocks.push(b);
        add.push(b);
      }
      p.segTable = add.map((b) => ({
        name: p.segs[b.seg].name,
        base: b.start,
        limit: b.size,
      }));
      return { ok: true };
    }
    const n = Math.ceil(p.size / this.fs),
      f = [];
    for (let i = 0; i < this.frames.length && f.length < n; i++)
      if (!this.frames[i]) f.push(i);
    if (f.length < n)
      return {
        ok: false,
        msg: `Requiere ${n} marcos y solo hay ${f.length} libres`,
      };
    f.forEach((i) => (this.frames[i] = p.pid));
    p.pageTable = f;
    return { ok: true };
  }
  free(p) {
    this.blocks = this.blocks.filter((b) => b.pid !== p.pid);
    for (let i = 0; i < this.frames.length; i++)
      if (this.frames[i] === p.pid) this.frames[i] = 0;
    p.segTable = [];
    p.pageTable = [];
  }
  translate(p, i, off) {
    if (this.mode === "seg") {
      const s = p.segTable[i];
      if (!s) return { ok: false, msg: `El segmento ${i} no existe` };
      if (off < 0 || off >= s.limit)
        return {
          ok: false,
          msg: `SEGMENTATION FAULT: desplazamiento ${off} ≥ límite ${s.limit} de ${s.name}`,
        };
      return {
        ok: true,
        msg: `Física = base ${hex(s.base)} + ${off} = ${hex(s.base + off)}`,
      };
    }
    const f = p.pageTable[i];
    if (f === undefined)
      return {
        ok: false,
        msg: `PAGE FAULT: la página ${i} no existe (el proceso tiene ${p.pageTable.length})`,
      };
    if (off < 0 || off >= this.fs)
      return {
        ok: false,
        msg: `Offset fuera del marco (0 a ${this.fs - 1})`,
      };
    if (i * this.fs + off >= p.size)
      return {
        ok: false,
        msg: `Acceso inválido: cae en la fragmentación interna del último marco`,
      };
    return {
      ok: true,
      msg: `Física = marco ${f} × ${this.fs} + ${off} = ${hex(f * this.fs + off)}`,
    };
  }
  runs() {
    if (this.mode === "seg") return this.blocks.map((b) => ({ ...b }));
    const r = [];
    let c = null;
    for (let i = 0; i < this.frames.length; i++) {
      const d = this.frames[i];
      if (!(d > 0)) {
        c = null;
        continue;
      }
      if (c && c.pid === d) c.size += this.fs;
      else {
        c = { start: i * this.fs, size: this.fs, pid: d };
        r.push(c);
      }
    }
    return r;
  }
  layout() {
    const r = this.runs().sort((a, b) => a.start - b.start),
      o = this.os ? [{ start: 0, size: this.os, pid: -1 }] : [];
    let p = this.os;
    for (const k of r) {
      if (k.start > p) o.push({ start: p, size: k.start - p, pid: 0 });
      o.push(k);
      p = k.start + k.size;
    }
    if (p < MEM) o.push({ start: p, size: MEM - p, pid: 0 });
    return o;
  }
}
class CPUScheduler {
  // Simulación por unidades de tiempo
  static run(list, algo, q) {
    const P = list
      .map((p) => ({
        id: p.pid,
        at: p.at,
        bt: p.bt,
        rem: p.bt,
        st: null,
        ct: 0,
      }))
      .sort((a, b) => a.at - b.at || a.id - b.id);
    const rq = [],
      tr = [];
    let t = 0,
      done = 0,
      i = 0,
      cur = null,
      used = 0;
    const adm = () => {
      while (i < P.length && P[i].at <= t) rq.push(P[i++]);
    };
    const best = () => {
      let k = 0;
      for (let j = 1; j < rq.length; j++) {
        const a = rq[j],
          b = rq[k];
        if (
          a.rem < b.rem ||
          (a.rem === b.rem && (a.at < b.at || (a.at === b.at && a.id < b.id)))
        )
          k = j;
      }
      return k;
    };
    adm();
    while (done < P.length) {
      if (!cur) {
        if (!rq.length) {
          tr.push({ t, run: null, q: [] });
          t++;
          adm();
          continue;
        }
        cur = rq.splice(algo === "fcfs" || algo === "rr" ? 0 : best(), 1)[0];
        used = 0;
      } else if (algo === "srtf" && rq.length) {
        const k = best();
        if (rq[k].rem < cur.rem) {
          rq.push(cur);
          cur = rq.splice(k, 1)[0];
        }
      }
      if (cur.st === null) cur.st = t;
      tr.push({ t, run: cur.id, q: rq.map((x) => x.id) });
      cur.rem--;
      used++;
      t++;
      adm();
      if (!cur.rem) {
        cur.ct = t;
        done++;
        cur = null;
      } else if (algo === "rr" && used >= q) {
        rq.push(cur);
        cur = null;
      }
    }
    const rows = P.map((p) => {
      const tat = p.ct - p.at,
        wt = tat - p.bt;
      return {
        id: p.id,
        at: p.at,
        bt: p.bt,
        ct: p.ct,
        tat,
        wt,
        rt: p.st - p.at,
        pen: tat / p.bt,
        lost: wt,
      };
    }).sort((a, b) => a.id - b.id);
    const avg = {};
    ["ct", "tat", "wt", "rt", "pen", "lost"].forEach(
      (k) => (avg[k] = rows.reduce((a, r) => a + r[k], 0) / rows.length),
    );
    let last = null,
      cs = 0;
    tr.forEach((x) => {
      if (x.run !== null) {
        if (last !== null && x.run !== last) cs++;
        last = x.run;
      }
    });
    return {
      tr,
      rows,
      avg,
      idle: tr.filter((x) => x.run === null).length,
      cs,
      end: t,
    };
  }
}
/* ===== Interfaz ===== */
/* ===== Interfaz ===== */
const $ = (id) => document.getElementById(id),
  mm = new MemoryManager(),
  logs = [];
const SO = { ".bss": 128, ".heap": 1024, ".stack": 128 },
  procs = [];

function segsOf(spec) {
  const o = [];
  for (const k of [".text", ".data", ".rdata"]) {
    const v = spec.exe[k] || 0;
    if (v > 0) o.push({ name: k, size: v * KB, kind: "exe", note: "" });
  }
  for (const k of [".bss", ".heap", ".stack"]) {
    let v = spec.so[k],
      note = "";
    if (v === null || v === undefined) {
      v = SO[k];
      note = "por defecto del SO";
    } else if (v <= 0 && k === ".stack") {
      v = SO[k];
      note = "pila obligatoria: el SO aplica su valor por defecto";
    }
    if (v > 0) o.push({ name: k, size: v * KB, kind: "so", note });
  }
  return o;
}

function addProc(name, at, bt, exe, so) {
  const spec = { exe, so };
  const p = new Process(name, segsOf(spec), at, bt);
  p.spec = spec;
  procs.push(p);
  return p;
}

// Procesos iniciales de ejemplo
[
  ["Navegador", 0, 8, [2048, 512, 256, 4096, 256]],
  ["Editor", 1, 4, [1024, 256, null, null, null]],
  ["Compilador", 2, 9, [3072, 512, 512, 2048, 256]],
  ["BaseDatos", 3, 5, [1024, 512, 256, 1024, 256]],
  ["Reproductor", 4, 2, [1536, 256, null, null, null]],
].forEach(([n, a, b, s]) =>
  addProc(
    n,
    a,
    b,
    { ".text": s[0], ".data": s[1], ".rdata": 0 },
    { ".bss": s[2], ".heap": s[3], ".stack": s[4] },
  ),
);

const P = (id) => procs.find((p) => p.pid === id),
  col = (p, s = 0) => `hsl(${p.hue} 55% ${64 + s * 4}%)`;

document.querySelectorAll("#nav button").forEach(
  (b) =>
    (b.onclick = () => {
      document
        .querySelectorAll("#nav button,.tab")
        .forEach((e) => e.classList.remove("on"));
      b.classList.add("on");
      $(b.dataset.t).classList.add("on");
      if (b.dataset.t === "t3") qe();
    }),
);

function log(m) {
  logs.unshift(m);
  $("log").innerHTML = logs.slice(0, 40).join("<br>");
}

function cfg() {
  mm.config($("mode").value, $("algo").value, +$("fs").value, OSRES);
  procs.forEach((p) => {
    p.state = "nuevo";
    p.reason = "";
    p.done = false;
    p.segTable = [];
    p.pageTable = [];
  });
  $("algo").parentElement.hidden = mm.mode === "pag";
  $("fs").parentElement.hidden = mm.mode === "seg";
  log(
    `Memoria reiniciada: ${mm.mode === "seg" ? "segmentación con " + $("algo").selectedOptions[0].text : "paginación con marcos de " + fmt(mm.fs)} · SO reservado ${fmt(mm.os)}`,
  );
  refresh();
}

function ld(id) {
  const p = P(id);
  if (p.state === "memoria") return;
  const r = mm.load(p);
  p.state = r.ok ? "memoria" : "rechazado";
  p.reason = r.ok ? "" : r.msg;
  p.done = false;
  log(
    r.ok
      ? `P${p.pid} ${p.name} cargado${mm.mode === "seg" ? " en " + p.segTable.map((s) => s.name + " " + hex(s.base)).join(", ") : " en " + p.pageTable.length + " marcos"}`
      : `<span class="bad">P${p.pid} ${p.name} rechazado: ${r.msg}</span>`,
  );
  refresh();
}

function fr(id) {
  const p = P(id);
  mm.free(p);
  p.state = "nuevo";
  p.reason = "";
  p.done = false;
  log(`P${p.pid} ${p.name} liberado`);
  refresh();
}

function loadAll() {
  [...procs]
    .sort((a, b) => a.at - b.at || a.pid - b.pid)
    .forEach((p) => ld(p.pid));
}

function createInstance() {
  const name = $("pn").value.trim() || `Proceso ${Process.n + 1}`,
    at = +$("pa").value,
    bt = +$("pb").value,
    num = (i) => {
      const v = $(i).value.trim();
      return v === "" ? null : Math.max(0, +v);
    };
  if (!(bt >= 1) || !(at >= 0)) {
    log('<span class="bad">Datos inválidos: BT ≥ 1 y AT ≥ 0</span>');
    return;
  }
  if (!num("x0")) {
    log('<span class="bad">El ejecutable necesita un .text mayor que 0</span>');
    return;
  }
  const p = addProc(
    name,
    at,
    bt,
    {
      ".text": num("x0"),
      ".data": num("x1") || 0,
      ".rdata": num("x2") || 0,
    },
    {
      ".bss": num("s0"),
      ".heap": num("s1"),
      ".stack": num("s2"),
    },
  );
  ld(p.pid);
}

function setT(id, k, x) {
  const v = +x;
  if (isFinite(v) && (k === "at" ? v >= 0 : v >= 1)) P(id)[k] = v;
  refresh();
}

function clearCpu() {
  R = null;
  ["gantt", "mtab", "ctab"].forEach((i) => ($(i).innerHTML = ""));
  $("mnote").textContent = "";
  $("st").textContent = "Vuelva a simular: el conjunto de procesos cambió.";
}

function cl(id) {
  const p = P(id);
  mm.free(p);
  procs.splice(procs.indexOf(p), 1);
  log(`${p.name} (P${p.pid}) cerrada; memoria liberada`);
  clearCpu();
  refresh();
}

function refresh() {
  renderMem();
  renderReady();
  const o = procs.filter((p) => p.state === "memoria"),
    v = $("isel").value;
  $("isel").innerHTML = o
    .map((p) => `<option value="${p.pid}">P${p.pid} ${p.name}</option>`)
    .join("");
  if (o.some((p) => String(p.pid) === v)) $("isel").value = v;
  renderInsp();
}

function renderMem() {
  const l = mm.layout(),
    used = l.filter((x) => x.pid > 0).reduce((a, x) => a + x.size, 0),
    hs = l.filter((x) => !x.pid);
  const usr = MEM - mm.os;
  let s = `SO reservado ${fmt(mm.os)} · Usuario ${fmt(usr)} · Usado ${fmt(used)} (${((used / usr) * 100).toFixed(1)}%) · Libre ${fmt(usr - used)} · `;
  if (mm.mode === "seg")
    s += `${hs.length} huecos, mayor ${fmt(Math.max(0, ...hs.map((x) => x.size)))}`;
  else {
    const ii = procs
      .filter((p) => p.state === "memoria")
      .reduce((a, p) => a + p.pageTable.length * mm.fs - p.size, 0);
    s += `${(usr - used) / mm.fs} marcos libres de ${usr / mm.fs} · Fragmentación interna total ${fmt(ii)}`;
  }
  $("stats").textContent = s;
  $("bar").innerHTML =
    (mm.os
      ? `<i style="top:0;height:${(mm.os / MEM) * 100}%;background:#cbd5e1" title="SO reservado ${hex(0)} a ${hex(mm.os - 1)} (${fmt(mm.os)})">SO reservado</i>`
      : "") +
    mm
      .runs()
      .map((r) => {
        const p = P(r.pid),
          sg = r.seg !== undefined ? p.segs[r.seg].name : "";
        return `<i style="top:${(r.start / MEM) * 100}%;height:${(r.size / MEM) * 100}%;background:${col(p, r.seg || 0)}" title="P${p.pid} ${p.name} ${sg} ${hex(r.start)} a ${hex(r.start + r.size - 1)} (${fmt(r.size)})">${r.size / MEM > 0.04 ? "P" + p.pid + " " + sg : ""}</i>`;
      })
      .join("");
  $("lay").innerHTML =
    "<tr><th>Inicio</th><th>Fin</th><th>Tamaño</th><th>Contenido</th></tr>" +
    l
      .map((x) => {
        const p = x.pid > 0 ? P(x.pid) : null;
        return `<tr class="${p ? "" : "fr"}"><td class="m">${hex(x.start)}</td><td class="m">${hex(x.start + x.size - 1)}</td><td>${fmt(x.size)}</td><td>${p ? "P" + p.pid + " " + p.name + (x.seg !== undefined ? " " + p.segs[x.seg].name : " (" + x.size / mm.fs + " marcos)") : x.pid < 0 ? "SO (reservado)" : "Libre"}</td></tr>`;
      })
      .join("");
  $("ptab").innerHTML =
    "<tr><th>PID</th><th>Instancia</th><th>Tamaño</th><th>AT</th><th>BT</th><th>Estado</th><th>Acciones</th></tr>" +
    procs
      .map(
        (p) =>
          `<tr><td class="m" style="color:${col(p)}">■ P${p.pid}</td><td>${p.name}</td><td>${fmt(p.size)}</td><td><input type="number" min="0" value="${p.at}" style="width:64px" onchange="setT(${p.pid},'at',this.value)"></td><td><input type="number" min="1" value="${p.bt}" style="width:64px" onchange="setT(${p.pid},'bt',this.value)"></td><td class="${p.state === "memoria" && !p.done ? "ok" : p.state === "rechazado" ? "bad" : ""}">${p.state === "rechazado" ? "En espera de memoria" : p.state === "memoria" ? (p.done ? "Terminado (aún en RAM)" : "Cargado / listo") : "Nuevo"}</td><td><button onclick="ld(${p.pid})">Cargar</button> <button onclick="fr(${p.pid})">Liberar</button> <button onclick="cl(${p.pid})">Cerrar</button></td></tr>`,
      )
      .join("");
  renderDefaults();
}

function renderDefaults() {
  [".bss", ".heap", ".stack"].forEach(
    (k, i) => ($("s" + i).placeholder = "def. " + SO[k]),
  );
  $("osdef").textContent =
    `Solo .text es obligatorio (> 0). En los segmentos del SO, dejar vacío aplica los valores por defecto configurados (${SO[".bss"]} KiB .bss, ${SO[".heap"]} KiB .heap, ${SO[".stack"]} KiB .stack) y 0 omite el segmento (excepto la pila).`;
}
function renderProgs() {
  const lv = $("lsel").value;
  $("lsel").innerHTML = progs
    .map((g) => `<option value="${g.id}">${g.name}</option>`)
    .join("");
  if (lv) $("lsel").value = lv;
  [".bss", ".heap", ".stack"].forEach(
    (k, i) => ($("s" + i).placeholder = "def. " + SO[k]),
  );
  $("osdef").textContent =
    `Valores por defecto del SO (KiB): .bss ${SO[".bss"]}, .heap ${SO[".heap"]}, .stack ${SO[".stack"]}. Se aplican cuando el programa no define el segmento; .text, .data y .rdata vienen del ejecutable.`;
  $("gtab").innerHTML =
    "<tr><th>Programa</th><th>Ejecutable (.exe)</th><th>Cargador y SO</th><th>AT</th><th>BT</th><th>Instancias</th><th>Acciones</th></tr>" +
    progs
      .map((g) => {
        const s = segsOf(g),
          f = (k) =>
            s
              .filter((x) => x.kind === k)
              .map(
                (x) =>
                  `<span class="m">${x.name}</span> ${fmt(x.size)}${x.note ? ` <span title="${x.note}">(def.)</span>` : ""}`,
              )
              .join(" · ");
        return `<tr><td><b>${g.name}</b></td><td>${f("exe")}</td><td>${f("so")}</td><td>${g.at}</td><td>${g.bt}</td><td>${g.count}</td><td><button class="p" onclick="launch(${g.id})">Nueva instancia</button> <button onclick="editProg(${g.id})">Editar</button></td></tr>`;
      })
      .join("");
}
function renderInsp() {
  const p = P(+$("isel").value),
    sg = mm.mode === "seg";
  $("il").firstChild.textContent = sg ? "Segmento (índice)" : "Página (número)";
  if (!p) {
    $("stab").innerHTML = "";
    $("itab").innerHTML =
      "<tr><td>Cargue un proceso para inspeccionar su tabla.</td></tr>";
    return;
  }
  $("stab").innerHTML =
    "<tr><th>Segmento</th><th>Tamaño</th><th>Origen</th></tr>" +
    p.segs
      .map(
        (s) =>
          `<tr><td class="m">${s.name}</td><td>${fmt(s.size)}</td><td>${s.kind === "exe" ? "Ejecutable (.exe)" : "Cargador / SO" + (s.note ? " · " + s.note : "")}</td></tr>`,
      )
      .join("");
  $("itab").innerHTML = sg
    ? "<tr><th>#</th><th>Segmento</th><th>Base</th><th>Límite (B)</th><th>Fin</th></tr>" +
      p.segTable
        .map(
          (s, i) =>
            `<tr><td>${i}</td><td>${s.name}</td><td class="m">${hex(s.base)}</td><td>${s.limit}</td><td class="m">${hex(s.base + s.limit - 1)}</td></tr>`,
        )
        .join("")
    : `<tr><th>Página</th><th>Marco</th><th>Dirección base</th></tr>` +
      p.pageTable
        .map(
          (f, i) =>
            `<tr><td>${i}</td><td>${f}</td><td class="m">${hex(f * mm.fs)}</td></tr>`,
        )
        .join("") +
      `<tr><td colspan="3">Fragmentación interna: ${p.pageTable.length * mm.fs - p.size} B</td></tr>`;
}
function trans() {
  const p = P(+$("isel").value);
  if (!p) {
    $("tr").textContent = "Cargue un proceso primero.";
    return;
  }
  const r = mm.translate(p, +$("ii").value, Number($("io").value));
  $("tr").className = "m " + (r.ok ? "ok" : "bad");
  $("tr").textContent = r.msg;
}
function renderReady() {
  const o = procs
    .filter((p) => p.state === "memoria")
    .sort((a, b) => a.at - b.at || a.pid - b.pid);
  $("rtab").innerHTML =
    "<tr><th>Orden</th><th>PID</th><th>Proceso</th><th>AT</th><th>BT</th><th>Ubicación</th></tr>" +
    (o.length
      ? o
          .map(
            (p, i) =>
              `<tr><td>${i + 1}</td><td>P${p.pid}</td><td>${p.name}</td><td>${p.at}</td><td>${p.bt}</td><td class="m">${mm.mode === "seg" ? p.segTable.map((s) => hex(s.base)).join(" ") : p.pageTable.length + " marcos"}</td></tr>`,
          )
          .join("")
      : '<tr><td colspan="6">No hay procesos listos. Cárguelos en la pestaña 1.</td></tr>');
  const w = procs.filter((p) => p.state === "rechazado");
  $("wq").innerHTML = w.length
    ? w.map((p) => `P${p.pid} ${p.name}: ${p.reason}`).join("<br>")
    : "Ninguno.";
}
/* ----- CPU ----- */
let R = null,
  K = 0,
  tm = null;
function qe() {
  const h = $("calg").value !== "rr";
  $("q").disabled = h;
  $("q").parentElement.hidden = h;
}
function sim() {
  const o = procs.filter((p) => p.state === "memoria");
  if (!o.length) {
    $("st").textContent = "Primero cargue procesos en memoria (pestaña 1).";
    return;
  }
  R = CPUScheduler.run(o, $("calg").value, Math.max(1, +$("q").value || 1));
  o.forEach((p) => (p.done = true));
  renderMem();
  $("sl").max = R.tr.length;
  K = R.tr.length;
  $("mtab").innerHTML =
    "<tr><th>PID</th><th>Proceso</th><th>AT</th><th>BT</th><th>CT</th><th>TAT</th><th>WT</th><th>RT</th><th>Penalidad</th><th>T. perdido</th></tr>" +
    R.rows
      .map(
        (r) =>
          `<tr><td>P${r.id}</td><td>${P(r.id).name}</td><td>${r.at}</td><td>${r.bt}</td><td>${r.ct}</td><td>${r.tat}</td><td>${r.wt}</td><td>${r.rt}</td><td>${r.pen.toFixed(2)}</td><td>${r.lost}</td></tr>`,
      )
      .join("") +
    `<tr><th colspan="4">Promedio</th>${["ct", "tat", "wt", "rt", "pen", "lost"].map((k) => `<th>${R.avg[k].toFixed(2)}</th>`).join("")}</tr>`;
  $("mnote").textContent =
    `TAT = CT − AT · WT = TAT − BT · RT = inicio − AT · Penalidad = TAT/BT · Tiempo perdido = WT (espera sin ejecutar). CPU ociosa: ${R.idle} u · Cambios de contexto: ${R.cs} (costo 0) · Tiempo perdido del sistema = ΣWT + ocio = ${R.rows.reduce((a, r) => a + r.lost, 0) + R.idle} u.`;
  draw();
}
function go(k) {
  if (!R) return;
  K = Math.max(0, Math.min(R.tr.length, k));
  draw();
}
function auto() {
  if (!R) sim();
  if (!R) return;
  clearInterval(tm);
  K = 0;
  draw();
  tm = setInterval(() => {
    if (K >= R.tr.length) return clearInterval(tm);
    go(K + 1);
  }, 450);
}
function draw() {
  $("gantt").innerHTML =
    R.tr
      .map((x, i) => {
        const p = x.run ? P(x.run) : null;
        return `<div class="c ${i < K ? "on" : ""}"><b style="background:${p ? col(p) : "#667"}">${p ? "P" + p.pid : "—"}</b><u>${x.t}</u></div>`;
      })
      .join("") + `<div class="c"><u>${R.end}</u></div>`;
  $("sl").value = K;
  const x = R.tr[K];
  $("st").textContent = x
    ? `t = ${K}: ${x.run ? "CPU ejecuta P" + x.run : "CPU ociosa"} · cola de listos: [${x.q.map((i) => "P" + i).join(", ")}]`
    : `t = ${R.end}: todos los procesos terminaron.`;
}
function cmp() {
  const o = procs.filter((p) => p.state === "memoria");
  if (!o.length) {
    $("st").textContent = "Primero cargue procesos en memoria (pestaña 1).";
    return;
  }
  const q = Math.max(1, +$("q").value || 1),
    A = [
      ["fcfs", "FCFS"],
      ["sjf", "SJF"],
      ["srtf", "SRTF"],
      ["rr", "RR (Q=" + q + ")"],
    ].map(([a, n]) => ({ n, r: CPUScheduler.run(o, a, q) }));
  const ks = ["tat", "wt", "rt", "pen"],
    mn = {};
  ks.forEach((k) => (mn[k] = Math.min(...A.map((x) => x.r.avg[k]))));
  $("ctab").innerHTML =
    "<tr><th>Algoritmo</th><th>TAT prom.</th><th>WT prom.</th><th>RT prom.</th><th>Penalidad prom.</th><th>Fin (CT máx.)</th><th>Ocio</th><th>Cambios ctx.</th><th>T. perdido sistema</th></tr>" +
    A.map(
      (x) =>
        `<tr><td>${x.n}</td>${ks.map((k) => `<td class="${x.r.avg[k] === mn[k] ? "best" : ""}">${x.r.avg[k].toFixed(2)}</td>`).join("")}<td>${x.r.end}</td><td>${x.r.idle}</td><td>${x.r.cs}</td><td>${x.r.rows.reduce((a, r) => a + r.lost, 0) + x.r.idle}</td></tr>`,
    ).join("");
}
/* ----- Pantalla inicial de parametrización ----- */
let OSRES = 1024 * KB; // memoria reservada al SO (bytes)
function ci() {
  const m = $("c_mode").value,
    fs = +$("c_fs").value,
    os = Math.max(0, Math.min(8192, +$("c_os").value || 0)) * KB,
    e = m === "pag" ? Math.ceil(os / fs) * fs : os;
  $("c_info").textContent = e
    ? `SO: ${hex(0)} a ${hex(e - 1)} (${fmt(e)}${e !== os ? ", redondeado a marcos completos" : ""}) · Memoria de usuario: ${hex(e)} a 0xFFFFFF (${fmt(MEM - e)})`
    : "Sin reserva: toda la memoria 0x000000 a 0xFFFFFF es de usuario";
}
function cs() {
  const s = $("c_mode").value === "seg";
  $("c_al").hidden = !s;
  $("c_fl").hidden = s;
  ci();
}
function begin() {
  const num = (i, mn, mx, d) => {
    const v = +$(i).value;
    return $(i).value !== "" && isFinite(v) ? Math.min(mx, Math.max(mn, v)) : d;
  };
  OSRES = num("c_os", 0, 8192, 1024) * KB;
  SO[".stack"] = num("c_stack", 1, 4096, 128);
  SO[".heap"] = num("c_heap", 0, 8192, 1024);
  SO[".bss"] = num("c_bss", 0, 4096, 128);
  $("mode").value = $("c_mode").value;
  $("algo").value = $("c_algo").value;
  $("fs").value = $("c_fs").value;
  $("calg").value = $("c_calg").value;
  $("q").value = num("c_q", 1, 999, 3);
  procs.forEach((p) => {
    p.segs = segsOf(p.spec);
  });
  cfg();
  if (R) clearCpu();
  qe();
  $("start").hidden = true;
  $("app").hidden = false;
  document.querySelector("#nav button").click();
}
function cq() {
  $("c_ql").hidden = $("c_calg").value !== "rr";
}
function reconf() {
  $("app").hidden = true;
  $("start").hidden = false;
}
cfg();
cs();
cq();
