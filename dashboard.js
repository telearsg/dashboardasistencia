const CSV_URL = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vS-scPYc7WfHhOTdYamIlw2-ZLt89lEocdMc1kyP5LDIrdW9AcOGH4Dzhl2kD6YB5Zkj1JNCOoFTrYy/pub?gid=517945101&single=true&output=csv';

function leerCsv(texto) {
  const filas = [];
  let fila = [];
  let campo = '';
  let entreComillas = false;
  texto = texto.replace(/^\uFEFF/, '');

  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (entreComillas) {
      if (c === '"' && texto[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') {
        entreComillas = false;
      } else {
        campo += c;
      }
    } else if (c === '"' && campo === '') {
      entreComillas = true;
    } else if (c === ',') {
      fila.push(campo);
      campo = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      filas.push([...fila, campo]);
      fila = [];
      campo = '';
    } else {
      campo += c;
    }
  }
  if (entreComillas) throw new Error('El CSV contiene un campo sin cerrar.');
  if (fila.length || campo) filas.push([...fila, campo]);
  return filas;
}

async function cargar() {
  const actualizar = el('actualizar');
  actualizar.disabled = true;
  el('estado').textContent = 'Cargando registros…';
  try {
    const respuesta = await fetch(CSV_URL, { cache: 'no-store', credentials: 'omit' });
    if (!respuesta.ok) throw new Error('Google devolvió el error ' + respuesta.status + '.');
    const texto = await respuesta.text();
    if (/^\s*</.test(texto)) throw new Error('El enlace devolvió una página web en lugar del CSV.');
    const datos = procesarHoras(leerCsv(texto));
    registros = datos.registros;
    const seleccionado = el('tecnico').value;
    const nombres = [...new Set(registros.map(r => r.nombre))]
      .sort((a, b) => a.localeCompare(b, 'es'));
    el('tecnico').replaceChildren(new Option('Todos', ''), ...nombres.map(n => new Option(n, n)));
    if (nombres.includes(seleccionado)) el('tecnico').value = seleccionado;
    if (!el('mes').value) el('mes').value = datos.mes;
    mostrar();
  } catch (error) {
    el('estado').textContent = 'No se pudo cargar el CSV. ' + error.message;
  } finally {
    actualizar.disabled = false;
  }
}

function procesarHoras(valores) {
  const normalizar = s => String(s ?? "").trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const encabezados = ['TECNICO', 'HORAS', 'HORAS EXTRA', 'HORA DE SALIDA (DIA)', 'SALIDA ALMUERZO', 'REGRESO ALMUERZO'];
  const cabecera = valores.findIndex(fila => encabezados.every(h => fila.map(normalizar).includes(h)));
  if (cabecera < 0) throw new Error('No se encontraron los encabezados de calculos.');
  const columnas = valores[cabecera].map(normalizar);
  const entrada = columnas.indexOf('SALIDA ALMUERZO') - 1;
  const salida = columnas.indexOf('REGRESO ALMUERZO') + 1;
  if (columnas[entrada] !== 'ENTRADA' || columnas[salida] !== 'SALIDA') {
    throw new Error('Revisa las columnas de marcaciones originales junto a las de almuerzo.');
  }
  const tecnico = columnas.indexOf('TECNICO');
  const proyecto = columnas.includes('PROYECTO')
    ? columnas.indexOf('PROYECTO')
    : columnas.indexOf('OBSERVACIONES');
  const feriado = columnas.indexOf('FERIADO');
  if (feriado < 0) throw new Error('Agrega la columna FERIADO en Calculos.');
  const extra = columnas.indexOf('HORAS EXTRA');
  const horas = columnas.indexOf('HORAS');
  const prevista = columnas.indexOf('HORA DE SALIDA (DIA)');
  const registros = [];
  valores.slice(cabecera + 1).forEach((celdas, i) => {
    const fila = columnas.map((_, indice) => String(celdas[indice] ?? ''));
    const nombre = fila[tecnico].trim();
    const fecha = fecha_(fila[entrada]);
    if (!nombre || !fecha) return;
    const fechaSalida = fecha_(fila[salida]);
    const horaSalida = segundos_(fila[salida].replace(/^\S+\s+/, ''), false);
    const dia = new Date(fecha + 'T00:00:00Z').getUTCDay();
    const horaEntrada = segundos_(fila[entrada].replace(/^\S+\s+/, ''), false);
    const jornadaCompletaExtra = dia === 0 || normalizar(fila[feriado]) === 'FERIADO';
    const horario = dia === 6 ? 14 * 3600 + 30 * 60 : segundos_(fila[prevista], false);
    const extraHoja = segundos_(fila[extra], true);
    const horasTrabajadas = segundos_(fila[horas], true);
    let total = 0;
    let revision = '';

    if (!jornadaCompletaExtra && dia !== 6) {
      if (extraHoja !== null) total = extraHoja;
      else revision = fila[extra].trim() ? 'Revisar formato de HORAS EXTRA' : 'Sin horas extra calculadas';
    } else if (!fila[salida].trim()) {
      revision = 'Pendiente de salida';
    } else if (fechaSalida !== fecha || horaSalida === null || horaEntrada === null || horaSalida < horaEntrada) {
      revision = 'Revisar marcación';
    } else if (jornadaCompletaExtra) {
      if (horasTrabajadas === null || horasTrabajadas > horaSalida - horaEntrada + 59) {
        revision = 'Revisar horas trabajadas';
      } else {
        total = horasTrabajadas;
      }
    } else {
      total = Math.max(0, horaSalida - Math.max(horario, horaEntrada));
    }

    const tipo = jornadaCompletaExtra || dia === 6 ? 'Extraordinarias' : 'Ordinarias';
    registros.push({ nombre, fecha, proyecto: (fila[proyecto] ?? '').trim(), salida: fila[salida],
      prevista: jornadaCompletaExtra ? '' : dia === 6 ? '14:30' : horario === null ? fila[prevista] : duracion(horario).slice(0, 5),
      extra: fila[extra], total, tipo, revision, fila: cabecera + i + 2 });
  });
  return { mes: new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Guayaquil', year: 'numeric', month: '2-digit' }).format(), registros };
}

function fecha_(valor) {
  const partes = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?=\s|$)/.exec(valor.trim());
  return partes ? partes[3] + '-' + partes[2].padStart(2, '0') + '-' + partes[1].padStart(2, '0') : '';
}

function segundos_(valor, duracion) {
  const texto = valor.toLowerCase().replace(/[\s.]/g, '');
  const partes = /^(\d+):(\d{2})(?::(\d{2}))?(am|pm)?$/.exec(texto);
  if (!partes) return null;
  let hora = Number(partes[1]);
  const min = Number(partes[2]);
  const seg = Number(partes[3] || 0);
  const periodo = partes[4];
  if (min > 59 || seg > 59 || (duracion && periodo)) return null;
  if (periodo) {
    if (hora < 1 || hora > 12) return null;
    hora = hora % 12 + (periodo === 'pm' ? 12 : 0);
  }
  return !duracion && hora > 23 ? null : hora * 3600 + min * 60 + seg;
}




const el = id => document.getElementById(id);
let registros = [];
function duracion(total) {
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}
function mostrar() {
  const tecnico = el('tecnico').value;
  const mes = el('mes').value;
  const visibles = registros.filter(r => (!tecnico || r.nombre === tecnico) && (!mes || r.fecha.startsWith(mes)))
    .sort((a,b) => b.fecha.localeCompare(a.fecha));
  const sumar = tipo => visibles.reduce((total, r) => total + (!r.revision && r.tipo === tipo ? r.total : 0), 0);
  const ordinarias = sumar('Ordinarias');
  const extraordinarias = sumar('Extraordinarias');
  el('ordinarias').textContent = duracion(ordinarias);
  el('extraordinarias').textContent = duracion(extraordinarias);
  el('total').textContent = duracion(ordinarias + extraordinarias);
  el('revisar').textContent = visibles.filter(r => r.revision && r.revision !== 'Pendiente de salida').length;
  el('estado').textContent = visibles.length ? visibles.length + ' registros. El total excluye pendientes y registros por revisar.' : 'No hay registros para este filtro.';
  el('filas').replaceChildren(...visibles.map(r => {
    const tr = document.createElement('tr');
    [r.fecha.split('-').reverse().join('/'),r.nombre,r.salida,r.prevista,r.tipo,r.revision ? '' : Math.floor(r.total / 60) + ' min',
      r.proyecto, r.revision ? r.revision + ' · fila ' + r.fila : 'Incluido'].forEach(v => {
      const td = tr.insertCell();
      td.textContent = v || '—';
    });
    if (r.revision) tr.className = 'revision';
    return tr;
  }));
}
el('tecnico').addEventListener('change', mostrar);
el('mes').addEventListener('change', mostrar);
el('actualizar').addEventListener('click', cargar);
cargar();
