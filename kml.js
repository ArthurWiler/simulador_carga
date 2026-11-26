/* ============================================================
   KML/KMZ da Análise Ambiental — ler o arquivo que o atendente
   importa e devolver o MESMO arquivo acrescido das áreas de
   restrição encontradas.

   Sem dependência nova: o KMZ é um ZIP, e os navegadores atuais
   (e o Node dos testes) já trazem DecompressionStream/
   CompressionStream com "deflate-raw" — o que falta para ler e
   gravar ZIP é só o envelope (cabeçalhos, diretório central, CRC),
   que está aqui.

   O original NÃO é reescrito: o KML de saída é o texto importado
   com uma <Folder> a mais no fim do <Document>. Reserializar o XML
   pelo DOM mudaria prefixos, espaços e entidades de um arquivo que
   outra pessoa desenhou, e o Google Earth/QGIS de quem recebe pode
   depender disso. Pelo mesmo motivo, num KMZ as demais entradas
   (ícones, imagens) voltam byte a byte.

   Roda nos dois lados: <script> no renderer (window.gsKml) e
   `require` nos testes, com o DOMParser injetado (o Node não tem).
   ============================================================ */

/* ---------------- CRC-32 (ZIP) ---------------- */
let _tabelaCrc = null;
function _crc32(bytes) {
  if (!_tabelaCrc) {
    _tabelaCrc = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      _tabelaCrc[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    crc = _tabelaCrc[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function _pelaStream(bytes, transformacao) {
  const stream = new Blob([bytes]).stream().pipeThrough(transformacao);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const _inflar = (bytes) =>
  _pelaStream(bytes, new DecompressionStream("deflate-raw"));
const _deflar = (bytes) =>
  _pelaStream(bytes, new CompressionStream("deflate-raw"));

/* ---------------- ZIP: leitura ----------------
   Pelo diretório central, que é onde os tamanhos são confiáveis: com o
   bit 3 ligado (comum em zips gerados em stream) o cabeçalho local traz
   zeros e o tamanho real vem depois dos dados. Devolve
   [{ nome, dados: Uint8Array }] na ordem do arquivo, sem diretórios. */
async function lerZip(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let fim = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      fim = i;
      break;
    }
  }
  if (fim < 0) throw new Error("O KMZ não é um arquivo ZIP válido.");
  const total = dv.getUint16(fim + 10, true);
  let p = dv.getUint32(fim + 16, true);
  if (p === 0xffffffff)
    throw new Error("KMZ em formato ZIP64 não é suportado.");
  const utf8 = new TextDecoder("utf-8");
  const latin = new TextDecoder("windows-1252");
  const out = [];
  for (let k = 0; k < total; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50)
      throw new Error("Diretório do KMZ corrompido.");
    const flags = dv.getUint16(p + 8, true);
    const metodo = dv.getUint16(p + 10, true);
    const tamComp = dv.getUint32(p + 20, true);
    const nLen = dv.getUint16(p + 28, true);
    const eLen = dv.getUint16(p + 30, true);
    const cLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const nomeBytes = u8.subarray(p + 46, p + 46 + nLen);
    const nome = (flags & 0x800 ? utf8 : latin).decode(nomeBytes);
    p += 46 + nLen + eLen + cLen;
    if (nome.endsWith("/")) continue;
    if (tamComp === 0xffffffff || local === 0xffffffff)
      throw new Error("KMZ em formato ZIP64 não é suportado.");
    if (dv.getUint32(local, true) !== 0x04034b50)
      throw new Error("Entrada do KMZ corrompida: " + nome);
    const ini =
      local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const comp = u8.slice(ini, ini + tamComp);
    let dados;
    if (metodo === 0) dados = comp;
    else if (metodo === 8) dados = await _inflar(comp);
    else throw new Error(`Compressão do KMZ não suportada (método ${metodo}).`);
    out.push({ nome, dados });
  }
  return out;
}

/* ---------------- ZIP: gravação ----------------
   `comprimir(nome)` decide por entrada: o KML vai com deflate (texto, e
   o contorno de uma UC tem milhares de vértices); imagens vão "stored",
   já são comprimidas. */
async function gravarZip(entradas, comprimir) {
  const enc = new TextEncoder();
  const agora = new Date();
  const hora =
    (agora.getHours() << 11) |
    (agora.getMinutes() << 5) |
    Math.floor(agora.getSeconds() / 2);
  const data =
    ((agora.getFullYear() - 1980) << 9) |
    ((agora.getMonth() + 1) << 5) |
    agora.getDate();
  const partes = [];
  const central = [];
  let pos = 0;
  for (const e of entradas) {
    const nome = enc.encode(e.nome);
    const crc = _crc32(e.dados);
    const deflate = comprimir ? comprimir(e.nome) : false;
    const corpo = deflate ? await _deflar(e.dados) : e.dados;
    const metodo = deflate ? 8 : 0;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x800, true); // nome em UTF-8
    lh.setUint16(8, metodo, true);
    lh.setUint16(10, hora, true);
    lh.setUint16(12, data, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, corpo.length, true);
    lh.setUint32(22, e.dados.length, true);
    lh.setUint16(26, nome.length, true);
    lh.setUint16(28, 0, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x800, true);
    ch.setUint16(10, metodo, true);
    ch.setUint16(12, hora, true);
    ch.setUint16(14, data, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, corpo.length, true);
    ch.setUint32(24, e.dados.length, true);
    ch.setUint16(28, nome.length, true);
    ch.setUint32(42, pos, true);
    partes.push(new Uint8Array(lh.buffer), nome, corpo);
    central.push(new Uint8Array(ch.buffer), nome);
    pos += 30 + nome.length + corpo.length;
  }
  const tamCentral = central.reduce((s, b) => s + b.length, 0);
  const fim = new DataView(new ArrayBuffer(22));
  fim.setUint32(0, 0x06054b50, true);
  fim.setUint16(8, entradas.length, true);
  fim.setUint16(10, entradas.length, true);
  fim.setUint32(12, tamCentral, true);
  fim.setUint32(16, pos, true);
  const tudo = partes.concat(central, [new Uint8Array(fim.buffer)]);
  const out = new Uint8Array(tudo.reduce((s, b) => s + b.length, 0));
  let o = 0;
  for (const b of tudo) {
    out.set(b, o);
    o += b.length;
  }
  return out;
}

/* ---------------- Texto do KML ----------------
   KML é UTF-8 por norma, mas arquivo exportado de programa antigo às
   vezes declara ISO-8859-1/windows-1252 — decodificar esse como UTF-8
   estraga todo nome acentuado. Lê a declaração e, na volta, o texto é
   gravado em UTF-8 com a declaração corrigida (_declaracaoUtf8). */
function _decodificarXml(bytes) {
  let u8 = bytes;
  if (u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) u8 = u8.subarray(3);
  const cab = new TextDecoder("latin1").decode(u8.subarray(0, 200));
  const m = cab.match(/<\?xml[^>]*encoding\s*=\s*["']([\w.-]+)["']/i);
  let rotulo = m ? m[1].toLowerCase() : "utf-8";
  try {
    return new TextDecoder(rotulo).decode(u8);
  } catch (e) {
    return new TextDecoder("utf-8").decode(u8);
  }
}
function _declaracaoUtf8(texto) {
  return texto.replace(
    /^(\s*<\?xml[^>]*encoding\s*=\s*["'])[\w.-]+(["'])/i,
    "$1UTF-8$2",
  );
}

/* ---------------- KML → GeoJSON ----------------
   Uma Feature por Placemark, com a geometria que ele tiver (Point,
   LineString, Polygon ou um GeometryCollection quando é MultiGeometry).
   Percorre o DOM pelo localName para não depender de prefixo (kml:,
   gx:) nem do suporte a "*" do getElementsByTagNameNS, que varia. */
const _localName = (n) => n.localName || String(n.nodeName).split(":").pop();

function _filhos(no, nome) {
  const out = [];
  for (let c = no.firstChild; c; c = c.nextSibling)
    if (c.nodeType === 1 && (!nome || _localName(c) === nome)) out.push(c);
  return out;
}
function _descendentes(no, nome, out = []) {
  for (let c = no.firstChild; c; c = c.nextSibling) {
    if (c.nodeType !== 1) continue;
    if (_localName(c) === nome) out.push(c);
    _descendentes(c, nome, out);
  }
  return out;
}
function _coordenadas(no) {
  const c = _descendentes(no, "coordinates")[0];
  if (!c) return [];
  return String(c.textContent || "")
    .replace(/,\s+/g, ",")
    .trim()
    .split(/\s+/)
    .map((t) => t.split(",").map(Number))
    .filter((v) => v.length >= 2 && isFinite(v[0]) && isFinite(v[1]))
    .map((v) => [v[0], v[1]]);
}
function _geometriasDe(no, out) {
  for (const c of _filhos(no)) {
    const n = _localName(c);
    if (n === "Point") {
      const cc = _coordenadas(c);
      if (cc.length) out.push({ type: "Point", coordinates: cc[0] });
    } else if (n === "LineString" || n === "LinearRing") {
      const cc = _coordenadas(c);
      if (cc.length >= 2) out.push({ type: "LineString", coordinates: cc });
    } else if (n === "Polygon") {
      const aneis = [];
      for (const b of _filhos(c, "outerBoundaryIs"))
        for (const r of _filhos(b, "LinearRing")) aneis.push(_coordenadas(r));
      for (const b of _filhos(c, "innerBoundaryIs"))
        for (const r of _filhos(b, "LinearRing")) aneis.push(_coordenadas(r));
      const validos = aneis.filter((a) => a.length >= 4);
      if (validos.length) out.push({ type: "Polygon", coordinates: validos });
    } else if (n === "MultiGeometry") {
      _geometriasDe(c, out);
    }
  }
  return out;
}

/* ---------------- Atributos do Placemark ----------------
   O que o Google Earth mostra no balão: a <description> (texto ou HTML),
   o <ExtendedData> (SchemaData/SimpleData do CAR, Data/value) e, como
   contexto, a descrição das <Folder>/<Document> que contêm o Placemark —
   é lá que os KMZ de loteamento trazem o empreendedor e a observação. */
const _texto = (no) => (no ? String(no.textContent || "").trim() : "");
const _textoFilho = (no, nome) => _texto(_filhos(no, nome)[0]);

function _dadosEstendidos(pm) {
  const out = [];
  for (const ed of _filhos(pm, "ExtendedData")) {
    for (const sd of _descendentes(ed, "SimpleData")) {
      const v = _texto(sd);
      if (v) out.push([sd.getAttribute("name") || "", v]);
    }
    for (const d of _descendentes(ed, "Data")) {
      const v = _textoFilho(d, "value");
      if (!v) continue;
      // displayName costuma vir com marcação ("<b>recibo</b>"): só o texto.
      const rotulo = _textoFilho(d, "displayName").replace(/<[^>]*>/g, "").trim();
      out.push([rotulo || d.getAttribute("name") || "", v]);
    }
  }
  return out;
}

// Folder/Document ancestrais com descrição, do mais externo ao mais interno.
function _contexto(pm) {
  const out = [];
  for (let p = pm.parentNode; p && p.nodeType === 1; p = p.parentNode) {
    const n = _localName(p);
    if (n !== "Folder" && n !== "Document") continue;
    const descricao = _textoFilho(p, "description");
    if (descricao) out.unshift({ nome: _textoFilho(p, "name") || null, descricao });
  }
  return out;
}

/* Estilo do Placemark: Style inline, ou styleUrl → Style / StyleMap
   (par "normal"). KML guarda cor como aabbggrr. Devolve
   { linha, linhaOpac, largura, preench, preenchOpac, semPreench } com o
   que existir, ou null. */
function _corDeKml(txt) {
  const h = String(txt || "").trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(h)) return null;
  return {
    cor: "#" + h.slice(6, 8) + h.slice(4, 6) + h.slice(2, 4),
    opac: parseInt(h.slice(0, 2), 16) / 255,
  };
}
function _indiceEstilos(doc) {
  const estilos = new Map();
  const mapas = new Map();
  for (const s of _descendentes(doc, "Style"))
    if (s.getAttribute("id")) estilos.set(s.getAttribute("id"), s);
  for (const m of _descendentes(doc, "StyleMap")) {
    if (!m.getAttribute("id")) continue;
    const par =
      _filhos(m, "Pair").find((p) => _textoFilho(p, "key") === "normal") ||
      _filhos(m, "Pair")[0];
    if (par) mapas.set(m.getAttribute("id"), _textoFilho(par, "styleUrl"));
  }
  return { estilos, mapas };
}
function _estiloDe(pm, indice) {
  let s = _filhos(pm, "Style")[0];
  if (!s) {
    let url = _textoFilho(pm, "styleUrl");
    for (let i = 0; i < 3 && url; i++) {
      const id = url.replace(/^.*#/, "");
      if (indice.estilos.has(id)) {
        s = indice.estilos.get(id);
        break;
      }
      url = indice.mapas.get(id);
    }
  }
  if (!s) return null;
  const out = {};
  const ls = _filhos(s, "LineStyle")[0];
  if (ls) {
    const c = _corDeKml(_textoFilho(ls, "color"));
    if (c) Object.assign(out, { linha: c.cor, linhaOpac: c.opac });
    const w = parseFloat(_textoFilho(ls, "width"));
    if (isFinite(w)) out.largura = w;
  }
  const ps = _filhos(s, "PolyStyle")[0];
  if (ps) {
    const c = _corDeKml(_textoFilho(ps, "color"));
    if (c) Object.assign(out, { preench: c.cor, preenchOpac: c.opac });
    if (_textoFilho(ps, "fill") === "0") out.semPreench = true;
  }
  return Object.keys(out).length ? out : null;
}

function extrairFeicoes(textoKml, DOMParserImpl) {
  const P =
    DOMParserImpl || (typeof DOMParser !== "undefined" ? DOMParser : null);
  if (!P) throw new Error("DOMParser indisponível.");
  const doc = new P().parseFromString(textoKml, "application/xml");
  const raiz = doc.documentElement;
  if (
    !raiz ||
    _localName(raiz) === "parsererror" ||
    doc.getElementsByTagName("parsererror").length
  )
    throw new Error("O arquivo não é um KML válido (XML malformado).");
  const feicoes = [];
  const indice = _indiceEstilos(doc);
  for (const pm of _descendentes(doc, "Placemark")) {
    const geoms = _geometriasDe(pm, []);
    if (!geoms.length) continue;
    const nomeEl = _filhos(pm, "name")[0];
    const nome = nomeEl ? String(nomeEl.textContent || "").trim() : "";
    feicoes.push({
      type: "Feature",
      properties: {
        nome: nome || null,
        idx: feicoes.length,
        descricao: _textoFilho(pm, "description") || null,
        dados: _dadosEstendidos(pm),
        contexto: _contexto(pm),
        estilo: _estiloDe(pm, indice),
      },
      geometry:
        geoms.length === 1
          ? geoms[0]
          : { type: "GeometryCollection", geometries: geoms },
    });
  }
  return feicoes;
}

/* ---------------- Arquivo importado ----------------
   { tipo:"kml"|"kmz", nome, texto, entradaKml, entradas, feicoes }.
   No KMZ o documento principal é o doc.kml da raiz ou, na falta dele, o
   primeiro .kml do arquivo — a regra do Google Earth. */
async function lerArquivo(nome, bytes, DOMParserImpl) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const ehZip = u8[0] === 0x50 && u8[1] === 0x4b;
  let tipo = "kml";
  let entradas = null;
  let entradaKml = null;
  let texto;
  if (ehZip) {
    tipo = "kmz";
    entradas = await lerZip(u8);
    const principal =
      entradas.find((e) => e.nome.toLowerCase() === "doc.kml") ||
      entradas.find((e) => e.nome.toLowerCase().endsWith(".kml"));
    if (!principal) throw new Error("O KMZ não contém nenhum arquivo .kml.");
    entradaKml = principal.nome;
    texto = _decodificarXml(principal.dados);
  } else {
    texto = _decodificarXml(u8);
  }
  const feicoes = extrairFeicoes(texto, DOMParserImpl);
  return { tipo, nome, texto, entradaKml, entradas, feicoes };
}

/* ---------------- Áreas de restrição → KML ---------------- */
function _escXml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
// "#RRGGBB" → "aabbggrr" (ordem do KML).
function _corKml(hex, alfa) {
  const h = String(hex || "#C8303F").replace("#", "").toLowerCase();
  return alfa + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2);
}
const _anelKml = (anel) =>
  anel.map((c) => `${+c[0].toFixed(7)},${+c[1].toFixed(7)}`).join(" ");
function _poligonoKml(aneis) {
  const [ext, ...ints] = aneis;
  return (
    "<Polygon><outerBoundaryIs><LinearRing><coordinates>" +
    _anelKml(ext) +
    "</coordinates></LinearRing></outerBoundaryIs>" +
    ints
      .map(
        (r) =>
          "<innerBoundaryIs><LinearRing><coordinates>" +
          _anelKml(r) +
          "</coordinates></LinearRing></innerBoundaryIs>",
      )
      .join("") +
    "</Polygon>"
  );
}
function _geometriaKml(g) {
  if (!g) return "";
  if (g.type === "Polygon") return _poligonoKml(g.coordinates);
  if (g.type === "MultiPolygon") {
    if (g.coordinates.length === 1) return _poligonoKml(g.coordinates[0]);
    return (
      "<MultiGeometry>" + g.coordinates.map(_poligonoKml).join("") + "</MultiGeometry>"
    );
  }
  return "";
}

/* A pasta acrescentada ao KML. `areas` = detalhesRestricoes (geo.js)
   com `feicoesNomes`; `info` = { data, incompletas:[rótulos] }. A pasta
   entra mesmo sem área nenhuma: o arquivo devolvido passa a registrar
   que a consulta foi feita, quando e se alguma camada ficou sem resposta.
   O xmlns explícito garante que a pasta seja KML mesmo num documento
   que use o namespace com prefixo (kml:Document). Estilo dentro de cada
   Placemark, e não por id, para não colidir com os estilos do original. */
function pastaRestricoes(areas, info) {
  const i = info || {};
  const linhas = [];
  linhas.push(
    "Consulta de restrição ambiental (IDE-Sisema, Reserva Legal do CAR, APPs)" +
      (i.data ? " em " + i.data : "") +
      ".",
  );
  linhas.push(
    areas.length
      ? `${areas.length} área(s) de restrição intersectam feições deste arquivo.`
      : "Nenhuma feição deste arquivo está em área de restrição nas camadas que responderam.",
  );
  if (i.incompletas && i.incompletas.length)
    linhas.push(
      "ATENÇÃO: consulta incompleta (camada sem resposta ou com resultado parcial): " +
        i.incompletas.join(", ") +
        ".",
    );
  let xml =
    '\n<Folder xmlns="http://www.opengis.net/kml/2.2">' +
    "<name>Restrições ambientais</name>" +
    `<description>${_escXml(linhas.join("\n"))}</description>`;
  for (const a of areas) {
    const geom = _geometriaKml(a.geometria && a.geometria.geometry);
    if (!geom) continue;
    const titulo = a.nome ? `${a.rotulo}: ${a.nome}` : a.rotulo;
    const desc = [
      "Tipo: " + (a.tipoNome || a.rotulo),
      a.nome ? "Área: " + a.nome : null,
      a.feicoesNomes && a.feicoesNomes.length
        ? "Feições do arquivo nesta área: " + a.feicoesNomes.join(", ")
        : null,
    ]
      .filter(Boolean)
      .join("\n");
    xml +=
      "<Placemark>" +
      `<name>${_escXml(titulo)}</name>` +
      `<description>${_escXml(desc)}</description>` +
      "<Style>" +
      `<LineStyle><color>${_corKml(a.cor, "ff")}</color><width>2.5</width></LineStyle>` +
      `<PolyStyle><color>${_corKml(a.cor, "55")}</color></PolyStyle>` +
      "</Style>" +
      geom +
      "</Placemark>";
  }
  return xml + "</Folder>\n";
}

/* O texto original + a pasta, inserida antes do ÚLTIMO </Document>.
   Sem <Document> (KML com um único Placemark/Folder na raiz), o conteúdo
   da raiz é envolvido num Document para caber a pasta ao lado. */
function kmlComRestricoes(texto, areas, info) {
  const pasta = pastaRestricoes(areas, info);
  const fechaDoc = [...texto.matchAll(/<\/(?:[\w.-]+:)?Document\s*>/g)].pop();
  if (fechaDoc)
    return (
      _declaracaoUtf8(texto.slice(0, fechaDoc.index)) +
      pasta +
      texto.slice(fechaDoc.index)
    );
  const abre = texto.match(/<(?:[\w.-]+:)?kml\b[^>]*>/);
  const fecha = [...texto.matchAll(/<\/(?:[\w.-]+:)?kml\s*>/g)].pop();
  if (!abre || !fecha) throw new Error("KML sem elemento <kml> raiz.");
  const ini = abre.index + abre[0].length;
  return (
    _declaracaoUtf8(texto.slice(0, ini)) +
    '<Document xmlns="http://www.opengis.net/kml/2.2">' +
    texto.slice(ini, fecha.index) +
    pasta +
    "</Document>" +
    texto.slice(fecha.index)
  );
}

/* O arquivo de saída, no mesmo formato do importado:
   { bytes: Uint8Array, nome } — nome = "<original>_restricoes.<ext>". */
async function montarSaida(arquivo, areas, info) {
  const texto = kmlComRestricoes(arquivo.texto, areas, info);
  const dados = new TextEncoder().encode(texto);
  const base =
    String(arquivo.nome || "arquivo").replace(/\.(kml|kmz)$/i, "") +
    "_restricoes";
  if (arquivo.tipo !== "kmz") return { bytes: dados, nome: base + ".kml" };
  // KML principal primeiro (é o que o Google Earth abre); o resto na ordem.
  const entradas = [{ nome: arquivo.entradaKml, dados }].concat(
    arquivo.entradas.filter((e) => e.nome !== arquivo.entradaKml),
  );
  const bytes = await gravarZip(entradas, (n) => /\.kml$/i.test(n));
  return { bytes, nome: base + ".kmz" };
}

const kml = {
  lerZip,
  gravarZip,
  extrairFeicoes,
  lerArquivo,
  pastaRestricoes,
  kmlComRestricoes,
  montarSaida,
};
if (typeof module !== "undefined" && module.exports) module.exports = kml;
if (typeof window !== "undefined") window.gsKml = kml;
