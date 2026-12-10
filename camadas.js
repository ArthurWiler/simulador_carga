/* ============================================================
   Camadas fixas da Análise Ambiental — KML/KMZ sempre ativos e
   visíveis no mapa (loteamentos com projeto aprovado, áreas com
   decisão judicial etc.). Clicar numa feição abre um balão com o
   que o arquivo traz: nome, descrição, dados estendidos e a
   descrição da pasta que a contém.

   Duas origens:
   - PUBLICADAS: um arquivo só, "Camadas Unificadas.kmz" na raiz do
     site, com todos os KMZ juntos. Cada <Folder> de topo dele é um KMZ
     original e vira uma camada, com situação (cor) própria. Vale para
     todo mundo; para atualizar, o administrador substitui o arquivo
     (mesmo nome) e faz o push.
   - LOCAIS: o arquivo importado pelo botão "Importar KML/KMZ" também
     vira camada fixa, mas só NESTE navegador (localStorage). Enquanto
     houver camada local, um aviso pede para encaminhar o arquivo ao
     administrador para publicação no git.

   As camadas vivem num pane próprio, acima das áreas de restrição
   (overlayPane): uma Unidade de Conservação enorme desenhada por cima
   tornaria o loteamento impossível de clicar. O clique continua
   chegando ao mapa (bubblingMouseEvents), então clicar num loteamento
   abre o balão E consulta a restrição daquele ponto.

   Depende de: Leaflet (window.L), kml.js (window.gsKml) e _escHtml
   (geo.js). Chamado pelo map.js: iniciarCamadasFixas(mapa) ao criar o
   mapa e adicionarCamadaLocal(arquivo) ao importar.
   ============================================================ */
const CAMADAS_DIR = "camadas/";
const CAMADAS_ARQUIVO = "Camadas Unificadas.kmz";
const CAMADAS_LOCAIS_CHAVE = "gs.camadasLocais.v1";
const CAMADAS_PANE = "camadasFixas";
// Contorno das 27 UFs — malha do IBGE (API de malhas v3, qualidade máxima),
// gravada como arquivo estático para não depender do IBGE em tempo de uso.
const LIMITES_ESTADOS = CAMADAS_DIR + "limites-estados.geojson";
const LIMITES_PANE = "limitesEstados";

let _cfMapa = null;
let _cfPublicadas = []; // [{ nome, layer }] — uma por pasta do arquivo unificado
let _cfFalhas = []; // o que não carregou (arquivo unificado, limites)
let _cfLocais = []; // [{ nome, texto, data, layer, publicada }]
let _cfCarregando = false;

const _cfSemExt = (n) => String(n || "").replace(/\.(kml|kmz)$/i, "").trim();
const _cfChave = (n) => _cfSemExt(n).toLowerCase().replace(/\s+/g, " ");

/* ---------------- HTML da descrição ----------------
   Descrição de KML pode ser HTML (tabelas, negrito, links). Só passa uma
   lista curta de tags e atributos; o resto vira texto. Sem <img>: o
   balão não deve buscar nada fora do site. Texto puro: escapa e mantém
   as quebras de linha. */
const _CF_TAGS = new Set(
  "b strong i em u br p div span table thead tbody tfoot tr td th ul ol li hr h1 h2 h3 h4 h5 h6 font small sup sub".split(
    " ",
  ),
);
function _cfHtmlSeguro(txt) {
  const s = String(txt || "").trim();
  if (!s) return "";
  if (!/<[a-z!/]/i.test(s)) return _escHtml(s).replace(/\r?\n/g, "<br>");
  const doc = new DOMParser().parseFromString(s, "text/html");
  const limpar = (no) => {
    let out = "";
    for (let c = no.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        out += _escHtml(c.textContent);
        continue;
      }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName.toLowerCase();
      if (tag === "script" || tag === "style") continue;
      const dentro = limpar(c);
      if (tag === "a") {
        const href = c.getAttribute("href") || "";
        out += /^https?:\/\//i.test(href)
          ? `<a href="${_escHtml(href)}" target="_blank" rel="noopener noreferrer">${dentro}</a>`
          : dentro;
      } else if (_CF_TAGS.has(tag)) {
        if (tag === "br" || tag === "hr") {
          out += `<${tag}>`;
          continue;
        }
        const attrs = ["colspan", "rowspan"]
          .filter((a) => /^\d+$/.test(c.getAttribute(a) || ""))
          .map((a) => ` ${a}="${c.getAttribute(a)}"`)
          .join("");
        out += `<${tag}${attrs}>${dentro}</${tag}>`;
      } else {
        out += dentro;
      }
    }
    return out;
  };
  return limpar(doc.body);
}

/* ---------------- Situação da camada ----------------
   A cor da camada vem da SITUAÇÃO da ligação (SITUACOES, geo.js), lida
   no texto que o arquivo traz: nome, descrição dos Placemarks e das
   pastas. Um arquivo é uma nota de serviço com uma decisão só, então a
   situação é por camada, não por feição. Ordem: a recusa ganha da
   condição, que ganha da liberação ("Clientes passíveis de conexão.
   Atenção aos documentos…" é condicionada). Sem nenhum termo conhecido,
   "indefinido" (cinza) — basta a descrição usar um dos termos abaixo. */
const _CF_TERMOS = [
  [
    "impeditivo",
    /nao realizar conex|nao (e )?possivel (a )?(conex|ligac|liber)|nao podemos|sem projeto aprovado|irregular|embargad/,
  ],
  ["condicionado", /custo|orcamento|atencao|em analise|aguard|pendente/],
  [
    "liberado",
    /passive(l|is) de (conexao|atendimento)|projeto aprovado|regularizad|\bregular\b|nao e parcelamento/,
  ],
];
function _cfSituacao(feicoes, nomeCamada) {
  const textos = [nomeCamada];
  for (const f of feicoes) {
    const p = f.properties || {};
    textos.push(p.descricao || "");
    for (const c of p.contexto || []) textos.push(c.descricao);
  }
  const t = textos
    .join(" ")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
  const achou = _CF_TERMOS.find(([, re]) => re.test(t));
  return achou ? achou[0] : "indefinido";
}

/* ---------------- Balão (popup) ---------------- */
function _cfPopup(f, nomeCamada, local, situacao) {
  const p = f.properties || {};
  const ctx = p.contexto || [];
  const titulo =
    p.nome || (ctx.length && ctx[ctx.length - 1].nome) || _cfSemExt(nomeCamada);
  const s = SITUACOES[situacao];
  let html =
    `<div class="cf-popup">` +
    `<div class="cf-popup-camada">${_escHtml(_cfSemExt(nomeCamada))}` +
    (local ? ` <span class="cf-popup-local">local — não publicada</span>` : "") +
    `</div>` +
    `<strong class="cf-popup-titulo">${_escHtml(titulo)}</strong>` +
    `<div class="cf-popup-situacao"><span class="mapa-legenda-cor" style="background:${s.cor}"></span>` +
    `${_escHtml(s.rotulo)}</div>`;
  if (p.descricao)
    html += `<div class="cf-popup-desc">${_cfHtmlSeguro(p.descricao)}</div>`;
  for (const c of ctx) {
    // A descrição da pasta repete a do Placemark em alguns arquivos.
    if (p.descricao && c.descricao.trim() === p.descricao.trim()) continue;
    html +=
      `<div class="cf-popup-ctx">` +
      (c.nome && c.nome !== titulo
        ? `<div class="cf-popup-ctx-nome">${_escHtml(c.nome)}</div>`
        : "") +
      `<div>${_cfHtmlSeguro(c.descricao)}</div></div>`;
  }
  if (p.dados && p.dados.length)
    html +=
      `<table class="cf-popup-dados">` +
      p.dados
        .map(([k, v]) => `<tr><th>${_escHtml(k)}</th><td>${_escHtml(v)}</td></tr>`)
        .join("") +
      `</table>`;
  return html + `</div>`;
}

/* ---------------- Desenho ----------------
   Cor e traço padronizados pela situação; as cores próprias do KML são
   ignoradas. Preenchimento leve (0,15) para não esconder o satélite. */
function _cfDesenhar(feicoes, nomeCamada, local) {
  const L = window.L;
  const situacao = _cfSituacao(feicoes, nomeCamada);
  const cor = SITUACOES[situacao].cor;
  return L.geoJSON(
    { type: "FeatureCollection", features: feicoes },
    {
      pane: CAMADAS_PANE,
      style: () => ({
        pane: CAMADAS_PANE,
        color: cor,
        weight: 2.5,
        opacity: 1,
        fillColor: cor,
        fillOpacity: 0.15,
      }),
      pointToLayer: (f, ll) =>
        L.circleMarker(ll, {
          pane: CAMADAS_PANE,
          radius: 5,
          color: "#ffffff",
          weight: 1.5,
          fillColor: cor,
          fillOpacity: 1,
        }),
      onEachFeature: (f, lyr) =>
        lyr.bindPopup(() => _cfPopup(f, nomeCamada, local, situacao), {
          maxWidth: 360,
          className: "cf-popup-wrap",
        }),
    },
  ).addTo(_cfMapa);
}

/* ---------------- Publicadas (arquivo unificado) ----------------
   As feições são agrupadas pela pasta de topo (properties.pasta, do
   kml.js): cada grupo é um KMZ original, com nome e situação próprios.
   Placemark fora de pasta vira a camada com o nome do arquivo.
   "no-cache": o arquivo é substituído com o mesmo nome, então o
   navegador precisa revalidar a cada visita. */
async function _cfCarregarPublicadas() {
  try {
    const r = await fetch(encodeURIComponent(CAMADAS_ARQUIVO), {
      cache: "no-cache",
    });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const arq = await window.gsKml.lerArquivo(CAMADAS_ARQUIVO, bytes);
    if (!arq.feicoes.length) throw new Error("sem feições");
    const grupos = new Map();
    for (const f of arq.feicoes) {
      const nome = f.properties.pasta || _cfSemExt(CAMADAS_ARQUIVO);
      if (!grupos.has(nome)) grupos.set(nome, []);
      grupos.get(nome).push(f);
    }
    for (const [nome, feicoes] of grupos)
      _cfPublicadas.push({ nome, layer: _cfDesenhar(feicoes, nome, false) });
  } catch (e) {
    _cfFalhas.push(CAMADAS_ARQUIVO);
  }
}

/* ---------------- Limites dos estados ----------------
   Só o contorno, sem preenchimento e sem clique: o pane tem
   pointer-events none, então o clique segue para o mapa (consulta da
   restrição) e para as camadas fixas. Duas linhas com o mesmo traçado —
   halo escuro largo + linha amarela fina — para ler tanto no satélite
   quanto no mapa de ruas. */
async function _cfCarregarLimites() {
  try {
    const r = await fetch(LIMITES_ESTADOS);
    if (!r.ok) throw new Error("HTTP " + r.status);
    const dados = await r.json();
    const L = window.L;
    const linha = (color, weight, opacity) =>
      L.geoJSON(dados, {
        pane: LIMITES_PANE,
        interactive: false,
        style: () => ({ color, weight, opacity, fill: false }),
      }).addTo(_cfMapa);
    linha("#000000", 4, 0.45);
    linha("#FFD600", 1.6, 1);
  } catch (e) {
    _cfFalhas.push("limites dos estados");
  }
}

/* ---------------- Locais (localStorage) ----------------
   Guarda o TEXTO do KML (o doc.kml, no caso de KMZ): é o que basta para
   redesenhar, e cabe no armazenamento. Tudo em try/catch — navegador em
   modo privado ou com o armazenamento cheio continua funcionando, só
   sem lembrar a camada na próxima visita. */
function _cfLerLocais() {
  try {
    const v = JSON.parse(localStorage.getItem(CAMADAS_LOCAIS_CHAVE) || "[]");
    return Array.isArray(v) ? v.filter((c) => c && c.nome && c.texto) : [];
  } catch (e) {
    return [];
  }
}
function _cfGravarLocais() {
  try {
    localStorage.setItem(
      CAMADAS_LOCAIS_CHAVE,
      JSON.stringify(
        _cfLocais.map(({ nome, texto, data }) => ({ nome, texto, data })),
      ),
    );
    return true;
  } catch (e) {
    return false;
  }
}

function _cfDesenharLocal(c) {
  try {
    const feicoes = window.gsKml.extrairFeicoes(c.texto);
    if (!feicoes.length) return null;
    return _cfDesenhar(feicoes, c.nome, true);
  } catch (e) {
    return null;
  }
}

function _cfEhPublicada(nome) {
  const k = _cfChave(nome);
  return _cfPublicadas.some((p) => _cfChave(p.nome) === k);
}

// Chamado pelo map.js depois de ler o arquivo importado pelo botão.
function adicionarCamadaLocal(arquivo) {
  if (!_cfMapa || !arquivo || !arquivo.texto) return;
  if (_cfEhPublicada(arquivo.nome)) {
    _cfRender(`“${_cfSemExt(arquivo.nome)}” já está publicada entre as camadas fixas.`);
    return;
  }
  // Reimportar o mesmo arquivo substitui a versão anterior.
  const k = _cfChave(arquivo.nome);
  _cfLocais
    .filter((c) => _cfChave(c.nome) === k)
    .forEach((c) => c.layer && _cfMapa.removeLayer(c.layer));
  _cfLocais = _cfLocais.filter((c) => _cfChave(c.nome) !== k);
  const c = {
    nome: arquivo.nome,
    texto: arquivo.texto,
    data: new Date().toLocaleString("pt-BR"),
  };
  c.layer = _cfDesenharLocal(c);
  _cfLocais.push(c);
  const salvou = _cfGravarLocais();
  c.naoSalva = !salvou;
  _cfRender();
}

function _cfRemoverLocal(i) {
  const c = _cfLocais[i];
  if (!c) return;
  if (c.layer && _cfMapa) _cfMapa.removeLayer(c.layer);
  _cfLocais.splice(i, 1);
  _cfGravarLocais();
  _cfRender();
}

/* ---------------- Painel abaixo do mapa ---------------- */
function _cfRender(nota) {
  const box = document.getElementById("ambCamadas");
  if (!box) return;
  let html = `<p class="mapa-hint cf-resumo">`;
  if (_cfCarregando) html += "Carregando camadas fixas…";
  else {
    const n = _cfPublicadas.length + _cfLocais.length;
    html += `<strong>Camadas fixas no mapa:</strong> ${n} — clique numa área ou ponto para ver as informações.`;
    if (_cfFalhas.length)
      html += ` <span class="cf-falha">Não carregaram: ${_cfFalhas.map(_escHtml).join(", ")}.</span>`;
  }
  html += `</p>`;
  // Classe própria (não .mapa-legenda): atualizarLegendaRestricoes (geo.js)
  // remove a .mapa-legenda que achar ao lado do mapa.
  html +=
    `<p class="cf-legenda">` +
    Object.values(SITUACOES)
      .map(
        (s) =>
          `<span class="mapa-legenda-cor" style="background:${s.cor}"></span>` +
          `<span class="mapa-legenda-rotulo">${_escHtml(s.rotulo)}</span>`,
      )
      .join(`<span class="mapa-legenda-sep">; </span>`) +
    `</p>`;
  if (nota) html += `<p class="mapa-hint cf-nota">${_escHtml(nota)}</p>`;
  if (_cfLocais.length) {
    html += alertHTML(
      "warn",
      `<strong>Camada(s) adicionada(s) só neste navegador.</strong> ` +
        `Ela(s) fica(m) sempre visível(is) aqui, mas os outros usuários não a(s) veem. ` +
        `<strong>Encaminhe o arquivo ao administrador</strong> para incluí-lo no ` +
        `<code>${_escHtml(CAMADAS_ARQUIVO)}</code> e deixá-lo disponível para todos.`,
    );
    html +=
      `<ul class="cf-locais">` +
      _cfLocais
        .map(
          (c, i) =>
            `<li><span>${_escHtml(c.nome)}` +
            (c.data ? ` <span class="cf-data">— adicionada em ${_escHtml(c.data)}</span>` : "") +
            (c.naoSalva
              ? ` <span class="cf-falha">(não foi possível guardar no navegador: some ao recarregar)</span>`
              : "") +
            (c.layer ? "" : ` <span class="cf-falha">(sem feições desenháveis)</span>`) +
            `</span><button type="button" class="secondary" data-cf-remover="${i}" ` +
            `title="Remover esta camada local">Remover</button></li>`,
        )
        .join("") +
      `</ul>`;
  }
  box.innerHTML = html;
}

/* ---------------- Entrada ---------------- */
async function iniciarCamadasFixas(mapa) {
  if (_cfMapa || !mapa || !window.L || !window.gsKml) return;
  _cfMapa = mapa;
  if (!mapa.getPane(CAMADAS_PANE)) {
    // Acima das restrições (overlayPane 400), abaixo dos marcadores (600).
    mapa.createPane(CAMADAS_PANE).style.zIndex = 450;
  }
  if (!mapa.getPane(LIMITES_PANE)) {
    // Acima do preenchimento das restrições (400), abaixo das camadas fixas.
    const p = mapa.createPane(LIMITES_PANE);
    p.style.zIndex = 420;
    p.style.pointerEvents = "none";
  }
  const box = document.getElementById("ambCamadas");
  if (box)
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-cf-remover]");
      if (b) _cfRemoverLocal(Number(b.dataset.cfRemover));
    });
  _cfLocais = _cfLerLocais();
  _cfLocais.forEach((c) => (c.layer = _cfDesenharLocal(c)));
  _cfCarregando = true;
  _cfRender();
  await Promise.all([_cfCarregarPublicadas(), _cfCarregarLimites()]);
  _cfCarregando = false;
  // Uma camada local que entretanto foi publicada sai da lista local.
  const publicadasAgora = _cfLocais.filter((c) => _cfEhPublicada(c.nome));
  if (publicadasAgora.length) {
    publicadasAgora.forEach((c) => c.layer && mapa.removeLayer(c.layer));
    _cfLocais = _cfLocais.filter((c) => !_cfEhPublicada(c.nome));
    _cfGravarLocais();
  }
  _cfRender();
}

window.iniciarCamadasFixas = iniciarCamadasFixas;
window.adicionarCamadaLocal = adicionarCamadaLocal;
