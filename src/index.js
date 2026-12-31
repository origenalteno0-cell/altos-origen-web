// Altos Origen: sitio estático + registro de pedidos Fácil Fit en D1 + panel /admin
import PRECIOS from './precios.json';
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function eq(a, b) {
  const x = new TextEncoder().encode(a || ''), y = new TextEncoder().encode(b || '');
  if (x.length !== y.length) return false;
  let r = 0; for (let i = 0; i < x.length; i++) r |= x[i] ^ y[i]; return r === 0;
}

async function limitar(env, binding, key) {
  try { if (env[binding]) { const { success } = await env[binding].limit({ key }); return success; } } catch (e) {}
  return true;
}
const ipDe = req => req.headers.get('cf-connecting-ip') || 'local';
async function sha(t) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('').slice(0, 32); }
const r2 = v => Math.round(v * 100) / 100;
const tel10 = t => { const d = String(t || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };

const normCode = c => (typeof c === 'string' ? c.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 24) : '');
async function buscarCodigo(env, c) {
  const code = normCode(c); if (!code) return null;
  return await env.DB.prepare('SELECT codigo, nutriologo, porcentaje FROM codigos WHERE codigo = ?1 AND activo = 1').bind(code).first();
}

async function guardar(req, env) {
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) return J({ ok: false }, 403);
  if (!(await limitar(env, 'RL_PEDIDO', ipDe(req)))) return J({ ok: false, error: 'limite' }, 429);
  const raw = await req.text();
  if (raw.length > 80000) return J({ ok: false }, 413);
  let d; try { d = JSON.parse(raw); } catch { return J({ ok: false }, 400); }
  if (d.acepta !== true) return J({ ok: false, error: 'aviso' }, 400);
  const nombre = str(d.nombre, 80);
  // El servidor recalcula cada precio con su propia lista: no confía en lo que manda el navegador.
  const alertas = [];
  const productos = (Array.isArray(d.productos) ? d.productos.slice(0, 80) : []).map(p => {
    const id = str(p?.id, 80), o = PRECIOS[id];
    if (!o) { alertas.push('producto desconocido'); return null; }
    const q = Number.isInteger(p?.q) && p.q >= 1 && p.q <= 99 ? p.q : null;
    let g = 0;
    if (!o.u) { g = Number.isInteger(p?.g) ? p.g : null; const [a, b] = o.cut ? [250, 350] : [30, 3000]; if (g === null || g < a || g > b) g = null; }
    if (q === null || g === null) { alertas.push('cantidad inválida'); return null; }
    const pr = o.pres && o.pres.includes(p?.pr) ? p.pr : '';
    const sub = o.p == null ? null : r2(o.u ? o.p * q : o.p * g * q / 1000);
    if (sub !== null && num(p?.sub) !== null && Math.abs(num(p.sub) - sub) > 0.01) alertas.push('precio distinto en ' + o.n);
    return { id, n: o.n, pr, g: o.u ? null : g, q, u: o.u ? (q === 1 ? o.u : o.u + (o.u === 'docena' ? 's' : 's')) : '', sub };
  }).filter(Boolean);
  if (!nombre || !productos.length) return J({ ok: false }, 400);
  const cod = await buscarCodigo(env, d.codigo);
  const bruto = r2(productos.reduce((a, p) => a + (p.sub || 0), 0));
  const descuento = cod ? r2(bruto * cod.porcentaje / 100) : null;
  const totalSrv = r2(bruto - (descuento || 0));
  if (num(d.total) !== null && Math.abs(num(d.total) - totalSrv) > 0.02) alertas.push('total distinto (' + num(d.total) + ')');
  // Evita duplicados por doble toque: mismo pedido en los últimos 3 minutos.
  const huella = await sha(nombre + '|' + tel10(d.whatsapp) + '|' + JSON.stringify(productos) + '|' + str(d.cuando, 160));
  const dup = await env.DB.prepare("SELECT id FROM pedidos WHERE huella = ?1 AND creado > datetime('now','-3 minutes')").bind(huella).first();
  if (dup) return J({ ok: true, duplicado: true });
  await env.DB.prepare(`INSERT INTO pedidos (nombre, whatsapp, entrega, direccion, cuando, nutriologo, notas, productos, porciones, gramos, total, mensaje, codigo, descuento, alerta, huella)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`).bind(
    nombre, tel10(d.whatsapp) || str(d.whatsapp, 20), str(d.entrega, 60), str(d.direccion, 200), str(d.cuando, 120),
    str(d.nutriologo, 80), str(d.notas, 400), JSON.stringify(productos),
    productos.filter(p => !p.u).reduce((a, p) => a + p.q, 0), productos.filter(p => !p.u).reduce((a, p) => a + p.g * p.q, 0), totalSrv, str(d.mensaje, 20000),
    cod ? cod.codigo : null, descuento, alertas.length ? [...new Set(alertas)].join('; ').slice(0, 300) : null, huella
  ).run();
  return J({ ok: true });
}

const money = v => { if (v == null) return '—'; const n = Math.round(Number(v) * 100) / 100; return '$' + n.toLocaleString('es-MX', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }); };
const fecha = s => new Date(s.replace(' ', 'T') + 'Z').toLocaleString('es-MX', { timeZone: 'America/Mexico_City', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const nuevaClave = () => { const a = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; return [...crypto.getRandomValues(new Uint32Array(22))].map(x => a[x % a.length]).join(''); };
const ESTADOS = { pendiente: 'Pendiente', entregado: 'Entregado', cancelado: 'Cancelado' };
const HTMLH = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };

async function admin(req, env, url) {
  const k = url.searchParams.get('k') || '';
  if (!env.ADMIN_KEY || !eq(k, env.ADMIN_KEY)) return new Response('No autorizado', { status: 401 });
  if (req.method === 'POST' && url.pathname === '/admin/codigos') {
    const f = await req.formData();
    const accion = f.get('accion'), code = normCode(f.get('codigo'));
    if (accion === 'guardar') {
      const nut = str(f.get('nutriologo'), 80), pct = Number(f.get('porcentaje')), sid = Number(f.get('socio_id')) || null;
      if (code && nut && pct > 0 && pct <= 50) await env.DB.prepare('INSERT INTO codigos (codigo, nutriologo, porcentaje, activo, socio_id) VALUES (?1, ?2, ?3, 1, ?4) ON CONFLICT(codigo) DO UPDATE SET nutriologo = ?2, porcentaje = ?3, socio_id = ?4').bind(code, nut, pct, sid).run();
    } else if (accion === 'activar' && code) {
      await env.DB.prepare('UPDATE codigos SET activo = 1 - activo WHERE codigo = ?1').bind(code).run();
    } else if (accion === 'borrar' && code) {
      await env.DB.prepare('DELETE FROM codigos WHERE codigo = ?1').bind(code).run();
    }
    return Response.redirect(new URL('/admin?k=' + encodeURIComponent(k) + '#codigos', url).toString(), 303);
  }
  if (req.method === 'POST' && url.pathname === '/admin/socios') {
    const f = await req.formData(), accion = f.get('accion'), id = Number(f.get('id'));
    const nombre = str(f.get('nombre'), 80), com = Math.max(0, Math.min(50, Number(f.get('comision')) || 0));
    if (accion === 'crear' && nombre) await env.DB.prepare('INSERT INTO socios (nombre, clave, comision) VALUES (?1, ?2, ?3)').bind(nombre, nuevaClave(), com).run();
    else if (accion === 'editar' && id && nombre) await env.DB.prepare('UPDATE socios SET nombre = ?1, comision = ?2 WHERE id = ?3').bind(nombre, com, id).run();
    else if (accion === 'clave' && id) await env.DB.prepare('UPDATE socios SET clave = ?1 WHERE id = ?2').bind(nuevaClave(), id).run();
    else if (accion === 'borrar' && id) { await env.DB.prepare('UPDATE codigos SET socio_id = NULL WHERE socio_id = ?1').bind(id).run(); await env.DB.prepare('DELETE FROM socios WHERE id = ?1').bind(id).run(); }
    return Response.redirect(new URL('/admin?k=' + encodeURIComponent(k) + '#socios', url).toString(), 303);
  }
  if (req.method === 'POST' && url.pathname === '/admin/pedidos') {
    const f = await req.formData(), id = Number(f.get('id')), est = String(f.get('estado'));
    if (id && ESTADOS[est]) await env.DB.prepare('UPDATE pedidos SET estado = ?1 WHERE id = ?2').bind(est, id).run();
    return Response.redirect(new URL('/admin?k=' + encodeURIComponent(k) + '#p' + id, url).toString(), 303);
  }
  const { results } = await env.DB.prepare('SELECT * FROM pedidos ORDER BY id DESC LIMIT 500').all();
  const { results: socios } = await env.DB.prepare(`SELECT s.*, COUNT(p.id) AS pedidos, COALESCE(SUM(CASE WHEN p.estado='entregado' THEN p.total END),0) AS entregado,
    COALESCE(SUM(CASE WHEN p.estado='pendiente' THEN p.total END),0) AS pendiente, (SELECT GROUP_CONCAT(codigo, ', ') FROM codigos WHERE socio_id = s.id) AS codigos
    FROM socios s LEFT JOIN codigos c ON c.socio_id = s.id LEFT JOIN pedidos p ON p.codigo = c.codigo GROUP BY s.id ORDER BY s.creado DESC`).all();
  const base = url.origin;
  const { results: codigos } = await env.DB.prepare(`SELECT c.*, (SELECT nombre FROM socios WHERE id = c.socio_id) AS socio, COUNT(p.id) AS usos, COALESCE(SUM(p.total),0) AS vendido, COALESCE(SUM(p.descuento),0) AS descontado
    FROM codigos c LEFT JOIN pedidos p ON p.codigo = c.codigo GROUP BY c.codigo ORDER BY c.creado DESC`).all();
  if (url.pathname === '/admin/pedidos.csv') {
    const cols = ['id', 'creado', 'nombre', 'whatsapp', 'entrega', 'direccion', 'cuando', 'nutriologo', 'codigo', 'descuento', 'notas', 'productos', 'porciones', 'gramos', 'total', 'estado'];
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const rows = results.map(r => cols.map(c => cell(c === 'productos' ? JSON.parse(r.productos).map(p => `${p.n}${p.pr ? ' (' + p.pr + ')' : ''}: ${p.u ? p.q + ' ' + p.u : p.q + ' x ' + p.g + ' g'}`).join(' | ') : r[c])).join(','));
    return new Response('\ufeff' + [cols.join(','), ...rows].join('\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="pedidos-altos-origen.csv"', 'cache-control': 'no-store' } });
  }
  const porCliente = {};
  results.forEach(r => { const key = r.whatsapp || r.nombre; (porCliente[key] ||= { n: r.nombre, t: r.whatsapp, c: 0, total: 0, ult: r.creado }); porCliente[key].c++; porCliente[key].total += r.total || 0; });
  const clientes = Object.values(porCliente).sort((a, b) => b.c - a.c);
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Pedidos · Altos Origen</title>
<style>body{margin:0;font:15px system-ui,sans-serif;background:#F4F4F4;color:#24302A}header{background:#2C3B36;color:#fff;padding:16px 18px;position:sticky;top:0}h1{margin:0;font-size:20px}header a{color:#C9A27E;font-size:14px}main{padding:14px;max-width:900px;margin:0 auto}
.k{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px}.k div{background:#fff;border-radius:14px;padding:12px 14px;flex:1;min-width:120px}.k b{display:block;font-size:24px}
details{background:#fff;border-radius:14px;margin-bottom:10px;padding:12px 14px}summary{cursor:pointer;font-weight:700;list-style:none}summary small{font-weight:400;color:#6A6F69;display:block}
pre{white-space:pre-wrap;font:13px/1.45 system-ui;background:#F4F1EA;padding:10px;border-radius:10px}a.w{display:inline-block;margin-top:6px;background:#18A058;color:#fff;padding:8px 12px;border-radius:10px;text-decoration:none;font-weight:700}
h2{font-size:16px;margin:18px 0 8px}
form.n{background:#fff;border-radius:14px;padding:14px;display:grid;gap:10px;grid-template-columns:1fr 1fr 90px 1fr auto;align-items:end}
form.n select{font:16px system-ui;padding:10px;border:1px solid #ddd;border-radius:10px;min-width:0;background:#fff}
.est{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.est form{display:inline}.est button{padding:7px 10px}.est .on{outline:2px solid #18A058}
.lk{font:13px ui-monospace,monospace;background:#F4F1EA;padding:6px 8px;border-radius:8px;word-break:break-all;display:block;margin-top:4px}
form.n label{display:grid;gap:4px;font-size:13px;color:#6A6F69}form.n input{font:16px system-ui;padding:10px;border:1px solid #ddd;border-radius:10px;min-width:0}
@media(max-width:620px){form.n{grid-template-columns:1fr 1fr}}
button{font:600 14px system-ui;border:0;border-radius:10px;padding:10px 14px;cursor:pointer;background:#2C3B36;color:#fff}
button.s{background:#eee;color:#24302A;padding:7px 10px}button.r{background:#fde8e6;color:#B3261E;padding:7px 10px}
.cod{background:#fff;border-radius:14px;padding:12px 14px;margin-top:8px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:space-between}
.cod b{font-size:17px;letter-spacing:.04em}.cod .off{opacity:.5}.cod small{color:#6A6F69;display:block}
.cod form{display:inline}.tag{display:inline-block;background:#E5F6EC;color:#0F7A42;border-radius:999px;padding:2px 8px;font-size:12px;font-weight:700}table{width:100%;border-collapse:collapse;background:#fff;border-radius:14px;overflow:hidden;font-size:14px}td,th{padding:8px 10px;border-bottom:1px solid #eee;text-align:left}</style></head><body>
<header><h1>Pedidos Fácil Fit</h1><a href="/admin/pedidos.csv?k=${encodeURIComponent(k)}">Descargar en Excel (CSV)</a></header><main>
<div class="k"><div><b>${results.length}</b>pedidos</div><div><b>${clientes.length}</b>clientes</div><div><b>${money(results.reduce((a, r) => a + (r.total || 0), 0))}</b>total aprox.</div></div>
<h2 id="socios">Socios (gimnasios y nutriólogos)</h2>
<form class="n" method="post" action="/admin/socios?k=${encodeURIComponent(k)}" style="grid-template-columns:1fr 120px auto"><input type="hidden" name="accion" value="crear">
<label>Nombre del socio<input name="nombre" required maxlength="80" placeholder="Gimnasio Titán"></label>
<label>% comisión<input name="comision" type="number" min="0" max="50" step="0.5" required placeholder="5"></label>
<button>Agregar socio</button></form>
<p style="font-size:13px;color:#6A6F69;margin:6px 2px 0">Cada socio tiene su propio acceso privado. Ahí ve cuántos pedidos traen sus códigos y cuánto lleva ganado. Solo cuentan para su comisión los pedidos que marques como <b>Entregado</b>. No ve nombres, teléfonos ni direcciones de clientes.</p>
${socios.map(s => `<div class="cod"><div style="flex:1;min-width:240px"><b>${esc(s.nombre)}</b> <span class="tag">${esc(s.comision)}% comisión</span>
<small>Códigos: ${s.codigos ? esc(s.codigos) : 'ninguno (asígnale uno abajo)'} · ${s.pedidos} pedido${s.pedidos === 1 ? '' : 's'} · Entregado ${money(s.entregado)} · Comisión ${money(Math.round(s.entregado * s.comision) / 100)}${s.pendiente ? ' · Pendiente ' + money(s.pendiente) : ''}</small>
<small>Su acceso (compártelo solo con él):</small><span class="lk">${esc(base)}/socio?k=${esc(s.clave)}</span>
<details style="padding:8px 0 0;margin:0;background:none"><summary style="font-weight:600;font-size:13px">Editar</summary>
<form class="n" method="post" action="/admin/socios?k=${encodeURIComponent(k)}" style="grid-template-columns:1fr 100px auto;padding:10px 0 0"><input type="hidden" name="accion" value="editar"><input type="hidden" name="id" value="${s.id}">
<label>Nombre<input name="nombre" value="${esc(s.nombre)}" required maxlength="80"></label><label>% comisión<input name="comision" type="number" min="0" max="50" step="0.5" value="${esc(s.comision)}"></label><button>Guardar</button></form></details></div>
<div><form method="post" action="/admin/socios?k=${encodeURIComponent(k)}" onsubmit="return confirm('Se generará un acceso nuevo y el anterior dejará de funcionar. ¿Continuar?')"><input type="hidden" name="accion" value="clave"><input type="hidden" name="id" value="${s.id}"><button class="s">Nuevo acceso</button></form>
<form method="post" action="/admin/socios?k=${encodeURIComponent(k)}" onsubmit="return confirm('¿Borrar al socio ${esc(s.nombre)}? Sus códigos siguen funcionando, pero sin socio.')"><input type="hidden" name="accion" value="borrar"><input type="hidden" name="id" value="${s.id}"><button class="r">Borrar</button></form></div></div>`).join('') || '<p>Aún no hay socios.</p>'}
<h2 id="codigos">Códigos de descuento</h2>
<form class="n" method="post" action="/admin/codigos?k=${encodeURIComponent(k)}"><input type="hidden" name="accion" value="guardar">
<label>Código<input name="codigo" id="ncod" required maxlength="24" placeholder="ANA-7K3Q" style="text-transform:uppercase"></label>
<label>Nutriólogo<input name="nutriologo" required maxlength="80" placeholder="Lic. Ana López"></label>
<label>% desc.<input name="porcentaje" type="number" min="1" max="50" step="0.5" required placeholder="10"></label>
<label>Socio (gimnasio)<select name="socio_id"><option value="">— Ninguno —</option>${socios.map(s => `<option value="${s.id}">${esc(s.nombre)}</option>`).join('')}</select></label>
<button>Guardar</button></form>
<p style="margin:6px 2px 0"><button type="button" class="s" onclick="const n=(document.querySelector('[name=nutriologo]').value.normalize('NFD').replace(/[^A-Za-z]/g,'').toUpperCase().slice(0,4)||'NUT'),a='ABCDEFGHJKMNPQRSTUVWXYZ23456789',c=crypto.getRandomValues(new Uint32Array(4));document.getElementById('ncod').value=n+'-'+[...c].map(x=>a[x%a.length]).join('')">Sugerir código difícil de adivinar</button></p>
<p style="font-size:13px;color:#6A6F69;margin:6px 2px 0">Para cambiar el porcentaje o el nutriólogo de un código, vuelve a guardarlo con el mismo código.</p>
${codigos.map(c => `<div class="cod"><div class="${c.activo ? '' : 'off'}"><b>${esc(c.codigo)}</b> <span class="tag">${esc(c.porcentaje)}%</span>${c.activo ? '' : ' <small style="display:inline">(pausado)</small>'}<small>${esc(c.nutriologo)}${c.socio ? ' · Socio: ' + esc(c.socio) : ''} · ${c.usos} pedido${c.usos === 1 ? '' : 's'} · ${money(c.vendido)} vendido · ${money(c.descontado)} descontado</small></div>
<div><form method="post" action="/admin/codigos?k=${encodeURIComponent(k)}"><input type="hidden" name="accion" value="activar"><input type="hidden" name="codigo" value="${esc(c.codigo)}"><button class="s">${c.activo ? 'Pausar' : 'Activar'}</button></form>
<form method="post" action="/admin/codigos?k=${encodeURIComponent(k)}" onsubmit="return confirm('¿Borrar el código ${esc(c.codigo)}?')"><input type="hidden" name="accion" value="borrar"><input type="hidden" name="codigo" value="${esc(c.codigo)}"><button class="r">Borrar</button></form></div></div>`).join('') || '<p>Aún no hay códigos.</p>'}
<h2>Últimos pedidos</h2>
${results.map(r => `<details id="p${r.id}"><summary>${esc(r.nombre)} · ${money(r.total)} <span class="tag" style="${r.estado === 'entregado' ? '' : r.estado === 'cancelado' ? 'background:#eee;color:#666' : 'background:#FFF4D6;color:#8A5A00'}">${ESTADOS[r.estado] || 'Pendiente'}</span>${r.codigo ? ' <span class="tag">' + esc(r.codigo) + '</span>' : ''}${r.alerta ? ' <span class="tag" style="background:#FDE8E6;color:#B3261E">⚠ Revisar</span>' : ''}<small>${esc(fecha(r.creado))} · ${esc(r.cuando || '')}</small></summary>
${r.alerta ? '<p style="color:#B3261E;font-size:14px">⚠ ' + esc(r.alerta) + '. El total mostrado ya está recalculado con tus precios.</p>' : ''}<p>${esc(r.entrega)}${r.direccion ? ' · ' + esc(r.direccion) : ''}${r.nutriologo ? '<br>Nutriólogo: ' + esc(r.nutriologo) : ''}</p><pre>${esc(r.mensaje)}</pre>
${r.whatsapp ? `<a class="w" href="https://wa.me/52${esc(r.whatsapp.replace(/\D/g, '').slice(-10))}" target="_blank" rel="noopener">Escribir a ${esc(r.whatsapp)}</a>` : ''}
<div class="est">${Object.entries(ESTADOS).map(([e, t]) => `<form method="post" action="/admin/pedidos?k=${encodeURIComponent(k)}"><input type="hidden" name="id" value="${r.id}"><input type="hidden" name="estado" value="${e}"><button class="s${(r.estado || 'pendiente') === e ? ' on' : ''}">${t}</button></form>`).join('')}</div></details>`).join('') || '<p>Aún no hay pedidos.</p>'}
<h2>Clientes</h2><table><tr><th>Cliente</th><th>Pedidos</th><th>Total</th><th>Último</th></tr>${clientes.map(c => `<tr><td>${esc(c.n)}<br><small>${esc(c.t || '')}</small></td><td>${c.c}</td><td>${money(c.total)}</td><td>${esc(fecha(c.ult))}</td></tr>`).join('')}</table>
</main></body></html>`;
  return new Response(html, { headers: HTMLH });
}

// Portal de socios: cada gimnasio o nutriólogo ve solo sus códigos, sin datos de clientes.
const SCK = 'ao_socio';
const getCookie = (req, n) => { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + n + '=([^;]+)')); return m ? decodeURIComponent(m[1]) : ''; };
const pagina = (titulo, cuerpo) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${titulo} · Altos Origen</title>
<style>body{margin:0;font:15px/1.45 system-ui,sans-serif;background:#F3F8F5;color:#15211B}header{background:#0A8F52;color:#fff;padding:18px}header b{font-size:20px;display:block}header span{opacity:.85;font-size:14px}header a{color:#fff;float:right;font-size:13px;opacity:.85}main{padding:16px;max-width:760px;margin:0 auto}
.k{display:grid;grid-template-columns:repeat(2,1fr);gap:10px;margin-bottom:16px}.k div{background:#fff;border-radius:16px;padding:14px}.k b{display:block;font-size:26px;letter-spacing:-.02em}.k .g{background:#10B26C;color:#fff}.k small{color:#5F6B65}.k .g small{color:#E8FFF1}
h2{font-size:17px;margin:20px 0 8px}table{width:100%;border-collapse:collapse;background:#fff;border-radius:14px;overflow:hidden;font-size:14px}td,th{padding:9px 10px;border-bottom:1px solid #E1EAE4;text-align:left}th{font-size:12px;color:#5F6B65;font-weight:600}
.tag{display:inline-block;border-radius:999px;padding:2px 8px;font-size:12px;font-weight:700;background:#E5F6EC;color:#0F7A42}.p{background:#FFF4D6;color:#8A5A00}.c{background:#eee;color:#666}
form{background:#fff;border-radius:16px;padding:18px;display:grid;gap:12px;max-width:380px;margin:40px auto}input{font:16px system-ui;padding:12px;border:1px solid #ccd;border-radius:12px}button{font:700 16px system-ui;border:0;border-radius:12px;padding:13px;background:#10B26C;color:#fff;cursor:pointer}p.n{font-size:13px;color:#5F6B65}.e{color:#B3261E;font-size:14px}</style></head><body>${cuerpo}</body></html>`;

async function socio(req, env, url) {
  const ip = ipDe(req);
  if (url.pathname === '/socio/salir') return new Response(null, { status: 303, headers: { location: '/socio', 'set-cookie': `${SCK}=; Path=/socio; Max-Age=0; HttpOnly; Secure; SameSite=Lax` } });
  let clave = '', err = '';
  if (req.method === 'POST' && url.pathname === '/socio/entrar') {
    if (!(await limitar(env, 'RL_CODIGO', 'socio:' + ip))) err = 'Demasiados intentos. Espera un minuto.';
    else clave = str((await req.formData()).get('clave'), 64);
  } else if (url.searchParams.get('k')) {
    if (!(await limitar(env, 'RL_CODIGO', 'socio:' + ip))) err = 'Demasiados intentos. Espera un minuto.';
    else clave = str(url.searchParams.get('k'), 64);
  }
  if (clave) {
    const s = await env.DB.prepare('SELECT id FROM socios WHERE clave = ?1').bind(clave).first();
    if (s) return new Response(null, { status: 303, headers: { location: '/socio', 'set-cookie': `${SCK}=${encodeURIComponent(clave)}; Path=/socio; Max-Age=7776000; HttpOnly; Secure; SameSite=Lax` } });
    err = 'Esa clave de acceso no es válida.';
  }
  const ck = getCookie(req, SCK);
  const s = ck ? await env.DB.prepare('SELECT * FROM socios WHERE clave = ?1').bind(ck).first() : null;
  if (!s) return new Response(pagina('Acceso de socios', `<form method="post" action="/socio/entrar"><b style="font-size:20px">Altos Origen · Socios</b><p class="n">Escribe la clave de acceso que te compartió Altos Origen para ver los pedidos de tus códigos.</p>${err ? `<p class="e">${esc(err)}</p>` : ''}<input name="clave" required autocomplete="off" placeholder="Clave de acceso"><button>Entrar</button></form>`), { status: err ? 401 : 200, headers: HTMLH });
  const { results: cods } = await env.DB.prepare(`SELECT c.codigo, c.porcentaje, c.activo,
    COUNT(CASE WHEN p.estado='entregado' THEN 1 END) AS ent, COALESCE(SUM(CASE WHEN p.estado='entregado' THEN p.total END),0) AS vent,
    COUNT(CASE WHEN p.estado='pendiente' THEN 1 END) AS pen, COALESCE(SUM(CASE WHEN p.estado='pendiente' THEN p.total END),0) AS vpen
    FROM codigos c LEFT JOIN pedidos p ON p.codigo = c.codigo WHERE c.socio_id = ?1 GROUP BY c.codigo ORDER BY c.codigo`).bind(s.id).all();
  const { results: ped } = await env.DB.prepare(`SELECT p.creado, p.codigo, p.total, p.estado FROM pedidos p JOIN codigos c ON c.codigo = p.codigo WHERE c.socio_id = ?1 ORDER BY p.id DESC LIMIT 100`).bind(s.id).all();
  const { results: meses } = await env.DB.prepare(`SELECT strftime('%Y-%m', datetime(p.creado, '-6 hours')) AS mes, COUNT(*) AS n, COALESCE(SUM(p.total),0) AS v FROM pedidos p JOIN codigos c ON c.codigo = p.codigo WHERE c.socio_id = ?1 AND p.estado = 'entregado' GROUP BY mes ORDER BY mes DESC LIMIT 12`).bind(s.id).all();
  const com = v => Math.round(v * s.comision) / 100;
  const tEnt = cods.reduce((a, c) => a + c.vent, 0), nEnt = cods.reduce((a, c) => a + c.ent, 0), tPen = cods.reduce((a, c) => a + c.vpen, 0), nPen = cods.reduce((a, c) => a + c.pen, 0);
  const mesTxt = m => { const [y, mm] = m.split('-').map(Number); return new Date(y, mm - 1, 1).toLocaleDateString('es-MX', { month: 'long', year: 'numeric' }); };
  const cuerpo = `<header><a href="/socio/salir">Salir</a><b>${esc(s.nombre)}</b><span>Tu comisión: ${esc(s.comision)}% de las ventas entregadas con tus códigos</span></header><main>
<div class="k"><div class="g"><b>${money(com(tEnt))}</b><small>Comisión ganada</small></div><div><b>${nEnt}</b><small>Pedidos entregados</small></div><div><b>${money(tEnt)}</b><small>Ventas entregadas</small></div><div><b>${nPen}</b><small>Pendientes · ${money(com(tPen))} por confirmar</small></div></div>
<h2>Tus códigos</h2><table><tr><th>Código</th><th>Descuento</th><th>Entregados</th><th>Comisión</th></tr>${cods.map(c => `<tr><td><b>${esc(c.codigo)}</b>${c.activo ? '' : ' <span class="tag c">pausado</span>'}</td><td>${esc(c.porcentaje)}%</td><td>${c.ent}${c.pen ? ` <span class="tag p">+${c.pen} pend.</span>` : ''}</td><td>${money(com(c.vent))}</td></tr>`).join('') || '<tr><td colspan="4">Aún no tienes códigos asignados.</td></tr>'}</table>
<h2>Por mes</h2><table><tr><th>Mes</th><th>Pedidos</th><th>Ventas</th><th>Comisión</th></tr>${meses.map(m => `<tr><td>${esc(mesTxt(m.mes))}</td><td>${m.n}</td><td>${money(m.v)}</td><td>${money(com(m.v))}</td></tr>`).join('') || '<tr><td colspan="4">Todavía no hay pedidos entregados.</td></tr>'}</table>
<h2>Últimos pedidos con tus códigos</h2><table><tr><th>Fecha</th><th>Código</th><th>Total</th><th>Estado</th></tr>${ped.map(p => `<tr><td>${esc(fecha(p.creado))}</td><td>${esc(p.codigo)}</td><td>${money(p.total)}</td><td><span class="tag ${p.estado === 'entregado' ? '' : p.estado === 'cancelado' ? 'c' : 'p'}">${ESTADOS[p.estado] || 'Pendiente'}</span></td></tr>`).join('') || '<tr><td colspan="4">Aún no hay pedidos.</td></tr>'}</table>
<p class="n">La comisión se calcula sobre el total pagado (ya con el descuento) de los pedidos entregados. Los pendientes cuentan cuando Altos Origen confirma la entrega. Por privacidad no se muestran datos de los clientes.</p></main>`;
  return new Response(pagina(s.nombre, cuerpo), { headers: HTMLH });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/api/codigo') {
        if (!(await limitar(env, 'RL_CODIGO', ipDe(req)))) return J({ ok: false, error: 'limite' }, 429);
        const c = await buscarCodigo(env, url.searchParams.get('c'));
        return c ? J({ ok: true, codigo: c.codigo, porcentaje: c.porcentaje, nutriologo: c.nutriologo }) : J({ ok: false }, 404);
      }
      if (url.pathname === '/api/pedido') return req.method === 'POST' ? await guardar(req, env) : J({ ok: false }, 405);
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return await admin(req, env, url);
      if (url.pathname === '/socio' || url.pathname.startsWith('/socio/')) return await socio(req, env, url);
    } catch (e) { return J({ ok: false }, 500); }
    return env.ASSETS.fetch(req);
  }
};
