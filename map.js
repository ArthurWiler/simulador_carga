/* ============================================================
   Aba "Análise Ambiental" — mapa Leaflet + consulta de restrição
   ambiental (adaptado do módulo BT/MT da CEMIG para o Simulador
   de Carga). Fontes de coordenada (todas sincronizadas em duas
   vias com o pino): os campos amb_lat/amb_lon/amb_utm da própria
   aba e os campos lat_input/lon_input do card "Local de
   atendimento" (aba Simulador) — a análise de carga já tem sua
   implementação de coordenada (parseDMSCoordinate, validarLatLon,
   latLonToUTM) e ela é REUTILIZADA aqui; só a conversão inversa
   UTM → lat/long é definida neste arquivo. Digitar em qualquer
   campo move o pino e dispara a consulta (debounce, como no BT);
   clicar no mapa ou arrastar o pino preenche todos os campos
   (o que também atualiza UTM/distância de rede no simulador).
   Depende de: Leaflet (window.L), Turf (window.turf), geo.js
   (consultarRestricoesObra, desenharRestricoesNoMapa, …), core.js
   (alertHTML) e parseDMSCoordinate/validarLatLon do simulador.html.
   ============================================================ */
let mapaAmb = null;
let marcadorAmb = null;
let restricaoLayerAmb = null;
let carLayerAmb = null; // perímetro do imóvel CAR (SICAR), desenhado à parte
let _ambDebounce = null;
let _ambLastKey = "";
// Último resultado da consulta, guardado p/ re-renderizar o texto quando os
// switches de cenário mudam — trocar Zona/Rede não refaz a consulta WFS.
let _ambUltimo = null; // { lat, lng, res, car }
// Cenário do atendimento (switches da aba). Zona é semeada a partir do
// select #zona do Simulador na primeira abertura da aba; a partir daí o
// switch é independente (mudá-lo não volta para o Simulador).
let _ambCenario = { zona: "urbana", rede: "porta" };
let _ambZonaSemeada = false;

// Contorno do imóvel CAR no mapa — tracejado AMARELO de alto contraste
// (informativo). Legibilidade sobre satélite E ruas via halo escuro por baixo
// (COR_CAR_HALO), como faz o padrão de traçado amarelo em mapas.
const COR_CAR = "#FFEB00"; // amarelo vívido
const COR_CAR_HALO = "#1a1a1a"; // contorno escuro por baixo, p/ contraste

// Evita consultar/mover o pino com coordenada pela metade (como no BT:
// só reage quando lat e lng têm ao menos 5 dígitos digitados).
const _ambNDig = (s) => (String(s || "").match(/\d/g) || []).length;

function _ambStatus(msg, erro) {
  const el = document.getElementById("ambStatus");
  if (!el) return;
  el.textContent = msg || "";
  el.classList.toggle("err", !!erro);
}

// Lê e valida um par de campos de coordenada (aceita decimal ou GMS, via
// parseDMSCoordinate da análise de carga). Retorna { lat, lng } ou null.
function _lerParCoordenada(idLat, idLon) {
  const latEl = document.getElementById(idLat);
  const lonEl = document.getElementById(idLon);
  if (!latEl || !lonEl) return null;
  const latRaw = latEl.value.trim();
  const lonRaw = lonEl.value.trim();
  if (!latRaw || !lonRaw) return null;
  if (_ambNDig(latRaw) < 5 || _ambNDig(lonRaw) < 5) return null;
  try {
    const lat = parseDMSCoordinate(latRaw);
    const lng = parseDMSCoordinate(lonRaw);
    validarLatLon(lat, lng);
    return { lat, lng };
  } catch (e) {
    return null;
  }
}
// Coordenada digitada no simulador (Local de atendimento).
const lerCoordenadaFormulario = () =>
  _lerParCoordenada("lat_input", "lon_input");
// Coordenada digitada na própria aba ambiental.
const lerCoordenadaAmb = () => _lerParCoordenada("amb_lat", "amb_lon");

// Escreve num campo apenas se ele não está em edição — evita "roubar" o
// texto enquanto o usuário digita (a sincronização roda por debounce).
function _setValSeNaoFocado(id, v) {
  const el = document.getElementById(id);
  if (el && document.activeElement !== el) el.value = v;
}

// Espelha a coordenada nos campos da aba ambiental (lat/lon decimais + UTM
// no MESMO formato do utm_output do simulador, via latLonToUTM.label).
function _atualizarCamposAmb(lat, lng) {
  _setValSeNaoFocado("amb_lat", String(+lat.toFixed(6)));
  _setValSeNaoFocado("amb_lon", String(+lng.toFixed(6)));
  try {
    _setValSeNaoFocado("amb_utm", latLonToUTM(lat, lng).label);
  } catch (e) {}
}

// Espelha a coordenada nos campos do simulador e dispara os listeners de lá
// (UTM, distância de rede, recálculo). O dispatch também aciona o listener
// desta aba, mas a deduplicação por _ambLastKey evita consulta dupla.
function _espelharNoSimulador(lat, lng) {
  [
    ["lat_input", lat],
    ["lon_input", lng],
  ].forEach(([id, v]) => {
    const el = document.getElementById(id);
    if (el && document.activeElement !== el) {
      el.value = String(v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

/* ===== UTM → lat/long (inversa da latLonToUTM do simulador) =====
   WGS-84, fórmulas de Snyder/USGS — mesmo elipsoide e k0 da conversão
   de ida da análise de carga. Hemisfério Sul assumido (MG). */
function utmParaLatLon(zona, easting, northing, sul) {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const k0 = 0.9996;
  const e2 = f * (2 - f);
  const ep2 = e2 / (1 - e2);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const x = easting - 500000;
  const y = sul ? northing - 10000000 : northing;
  const M = y / k0;
  const mu = M / (a * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);
  const N1 = a / Math.sqrt(1 - e2 * sin1 * sin1);
  const T1 = tan1 * tan1;
  const C1 = ep2 * cos1 * cos1;
  const R1 = (a * (1 - e2)) / Math.pow(1 - e2 * sin1 * sin1, 1.5);
  const D = x / (N1 * k0);
  const lat =
    phi1 -
    ((N1 * tan1) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) *
          D ** 6) /
          720);
  const lon0 = (((zona - 1) * 6 - 180 + 3) * Math.PI) / 180;
  const lon =
    lon0 +
    (D -
      ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5) /
        120) /
      cos1;
  return { lat: (lat * 180) / Math.PI, lng: (lon * 180) / Math.PI };
}

// Interpreta a string de UTM do campo amb_utm. Aceita "23K 611111 7795555",
// "23S E:611111 N:7795555", "23 611111:7795555" etc. A letra de banda é
// ignorada: assume-se hemisfério Sul (área de concessão em MG) — mesmo "S"
// que a latLonToUTM do simulador usa no rótulo. Retorna { lat, lng } | null.
function utmStringParaLatLon(str) {
  const m = String(str == null ? "" : str)
    .trim()
    .match(
      /^(\d{1,2})\s*([a-z])?\s*[,;]?\s*E?\s*:?\s*(\d{5,7}(?:[.,]\d+)?)[\s,;:]+N?\s*:?\s*(\d{6,8}(?:[.,]\d+)?)\s*$/i,
    );
  if (!m) return null;
  const zona = parseInt(m[1]);
  if (zona < 1 || zona > 60) return null;
  const easting = parseFloat(m[3].replace(",", "."));
  const northing = parseFloat(m[4].replace(",", "."));
  const c = utmParaLatLon(zona, easting, northing, true);
  try {
    validarLatLon(c.lat, c.lng);
  } catch (e) {
    return null;
  }
  return c;
}

function initMapaAmbiental() {
  const div = document.getElementById("mapAmbiental");
  if (!div || !window.L || mapaAmb) return;
  // Enquadramento inicial: Praça Sete de Setembro (Pça 7), centro de Belo
  // Horizonte — marco zero da cidade (Av. Afonso Pena × Av. Amazonas).
  mapaAmb = window.L.map(div).setView([-19.9191, -43.9387], 15);
  // Camadas base alternáveis: Satélite (Esri World Imagery — mesma fonte
  // usada pelo Sisema; sem subdomínio {s} e eixos {z}/{y}/{x}) e Ruas (OSM).
  const ruas = window.L.tileLayer(
    "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    { maxZoom: 18, attribution: "© OpenStreetMap" },
  );
  const satelite = window.L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 18,
      attribution: "Esri",
    },
  );
  satelite.addTo(mapaAmb);
  window.L.control.layers({ Satélite: satelite, Ruas: ruas }).addTo(mapaAmb);
  mapaAmb.on("click", (e) => aplicarCoordDoMapa(e.latlng.lat, e.latlng.lng));
  // Feições do KML em análise ficam acima das camadas fixas (pane 450, ver
  // camadas.js): enquanto o arquivo está aberto, o azul/magenta da análise
  // é o que vale — inclusive sobre a cópia dele que vira camada local.
  mapaAmb.createPane(PANE_KML_ANALISE).style.zIndex = 460;
  // Camadas fixas (Camadas Unificadas.kmz + importadas neste navegador): sempre ativas.
  if (typeof iniciarCamadasFixas === "function") iniciarCamadasFixas(mapaAmb);
  setTimeout(() => mapaAmb.invalidateSize(), 200);
}

// Chamado pelo core.js (ativarAba) ao abrir a aba: cria o mapa na primeira
// visita, corrige o tamanho (o Leaflet mede errado em container oculto) e
// sincroniza com a coordenada já digitada no simulador.
function onAbaAmbiental() {
  initMapaAmbiental();
  if (mapaAmb) setTimeout(() => mapaAmb.invalidateSize(), 150);
  _semearZonaDoSimulador();
  sincronizarAmbientalDoFormulario();
}

// Semeia o switch de Zona com o select #zona do Simulador — UMA vez, na
// primeira abertura da aba em que o Simulador já tenha zona escolhida. Depois
// disso o switch é do atendente: reabrir a aba não desfaz a escolha dele, e
// mudar o switch nunca escreve de volta no Simulador.
function _semearZonaDoSimulador() {
  if (_ambZonaSemeada) return;
  const sel = document.getElementById("zona");
  const v = sel && sel.value;
  if (v !== "urbana" && v !== "rural") return; // vazio: tenta de novo depois
  _ambZonaSemeada = true;
  if (v === _ambCenario.zona) return;
  _ambCenario.zona = v;
  _pintarSwitchesAmb();
}

// Toggles binários da aba: id do switch → [campo do cenário, valor quando
// LIGADO, valor quando desligado]. Fonte única p/ pintar e p/ o clique.
const _AMB_SWITCHES = {
  "is-rural": ["zona", "rural", "urbana"],
  "is-extensao": ["rede", "extensao", "porta"],
};

// Reflete _ambCenario nos switches: data-state/aria-checked no botão (o CSS
// desliza o polegar) e .on no rótulo do lado vigente.
function _pintarSwitchesAmb() {
  Object.keys(_AMB_SWITCHES).forEach((id) => {
    const [campo, ligado] = _AMB_SWITCHES[id];
    const on = _ambCenario[campo] === ligado;
    const btn = document.getElementById(id);
    if (btn) {
      btn.dataset.state = on ? "checked" : "unchecked";
      btn.setAttribute("aria-checked", on ? "true" : "false");
    }
    const lblOn = document.querySelector(`[data-amb-on="${id}"]`);
    const lblOff = document.querySelector(`[data-amb-off="${id}"]`);
    if (lblOn) lblOn.classList.toggle("on", on);
    if (lblOff) lblOff.classList.toggle("on", !on);
  });
}

// Troca de cenário: repinta os switches e re-renderiza o texto a partir do
// último resultado em cache (sem refazer a consulta WFS). Sem consulta ainda,
// só guarda a escolha — a próxima consulta já sai no cenário certo.
function _aplicarCenarioAmb(campo, valor) {
  if (_ambCenario[campo] === valor) return;
  _ambCenario[campo] = valor;
  if (campo === "zona") _ambZonaSemeada = true; // escolha manual trava a semente
  _pintarSwitchesAmb();
  if (!_ambUltimo) return;
  const box = document.getElementById("ambResultado");
  if (box)
    box.innerHTML = _htmlResultadoAmb(
      _ambUltimo.lat,
      _ambUltimo.lng,
      _ambUltimo.res,
      _ambUltimo.car,
    );
}

// Clique no mapa / arrasto do pino → escreve nos campos da aba e do
// simulador e consulta. Mantém a funcionalidade original do pino.
function aplicarCoordDoMapa(lat, lng) {
  lat = +lat.toFixed(6);
  lng = +lng.toFixed(6);
  _atualizarCamposAmb(lat, lng);
  _espelharNoSimulador(lat, lng);
  moverMarcadorAmb(lat, lng);
  consultarAmbiental(lat, lng);
}

// Lat/long digitados na aba ambiental → normaliza o UTM, espelha no
// simulador, move o pino e consulta.
function aplicarCoordDosCamposAmb() {
  const c = lerCoordenadaAmb();
  if (!c) return;
  try {
    _setValSeNaoFocado("amb_utm", latLonToUTM(c.lat, c.lng).label);
  } catch (e) {}
  _espelharNoSimulador(c.lat, c.lng);
  moverMarcadorAmb(c.lat, c.lng);
  consultarAmbiental(c.lat, c.lng);
}

// UTM digitado na aba ambiental → converte, preenche lat/long (da aba e do
// simulador), move o pino e consulta.
function aplicarCoordDoUtmAmb() {
  const el = document.getElementById("amb_utm");
  const c = el && utmStringParaLatLon(el.value);
  if (!c) return;
  const lat = +c.lat.toFixed(6);
  const lng = +c.lng.toFixed(6);
  _setValSeNaoFocado("amb_lat", String(lat));
  _setValSeNaoFocado("amb_lon", String(lng));
  _espelharNoSimulador(lat, lng);
  moverMarcadorAmb(lat, lng);
  consultarAmbiental(lat, lng);
}

function moverMarcadorAmb(lat, lng) {
  if (!mapaAmb) return;
  const ll = window.L.latLng(lat, lng);
  if (marcadorAmb) {
    marcadorAmb.setLatLng([lat, lng]);
    if (!mapaAmb.getBounds().contains(ll))
      mapaAmb.setView(ll, Math.max(mapaAmb.getZoom(), 17));
  } else {
    marcadorAmb = window.L.marker([lat, lng], { draggable: true }).addTo(
      mapaAmb,
    );
    marcadorAmb.on("dragend", (e) => {
      const p = e.target.getLatLng();
      aplicarCoordDoMapa(p.lat, p.lng);
    });
    // Primeira aparição do pino: centraliza no zoom máximo dos tiles.
    const zMax = Number.isFinite(mapaAmb.getMaxZoom())
      ? mapaAmb.getMaxZoom()
      : 19;
    mapaAmb.setView(ll, zMax);
  }
  setTimeout(() => mapaAmb.invalidateSize(), 100);
}

// Coordenada digitada no simulador → campos da aba + pino + consulta (se o
// mapa já existe; antes da primeira visita, o onAbaAmbiental sincroniza).
function sincronizarAmbientalDoFormulario() {
  if (!mapaAmb) return;
  const c = lerCoordenadaFormulario();
  if (!c) return;
  _atualizarCamposAmb(c.lat, c.lng);
  moverMarcadorAmb(c.lat, c.lng);
  consultarAmbiental(c.lat, c.lng);
}

function _limparCamadasAmb() {
  if (mapaAmb && restricaoLayerAmb) mapaAmb.removeLayer(restricaoLayerAmb);
  restricaoLayerAmb = null;
  if (mapaAmb && carLayerAmb) mapaAmb.removeLayer(carLayerAmb);
  carLayerAmb = null;
  // Some com a legenda junto do contorno (desenharRestricoesNoMapa recria).
  if (mapaAmb && typeof atualizarLegendaRestricoes === "function")
    atualizarLegendaRestricoes(mapaAmb, null);
}

// Desenha o perímetro do imóvel CAR (Feature GeoJSON de consultarImovelCAR).
// Tracejado AMARELO de alto contraste, sem preenchimento: duas passadas — um
// halo escuro sólido por baixo e o tracejado amarelo por cima — para ficar
// legível tanto sobre satélite quanto sobre ruas. Popup com o nº do CAR/
// situação. Retorna um layerGroup (removido de uma vez no cleanup). Não
// reenquadra o mapa.
function desenharCARNoMapa(car) {
  if (!mapaAmb || !window.L || !car || !car.dentro || !car.feicao) return null;
  const f = car.feicao;
  if (!f.geometry) return null;
  const popup = car.nome ? "Imóvel CAR: " + car.nome : "Imóvel CAR";
  // Halo escuro por baixo: linha sólida um pouco mais grossa.
  const halo = window.L.geoJSON(f, {
    style: { color: COR_CAR_HALO, weight: 4, opacity: 0.85, fill: false },
    interactive: false,
  });
  // Tracejado amarelo por cima.
  const traco = window.L.geoJSON(f, {
    style: {
      color: COR_CAR,
      weight: 2.5,
      opacity: 1,
      dashArray: "6 5",
      fill: false,
    },
    onEachFeature: (feat, lyr) => lyr.bindPopup(popup),
  });
  return window.L.layerGroup([halo, traco]).addTo(mapaAmb);
}

async function consultarAmbiental(lat, lng) {
  if (!mapaAmb) return;
  if (!window.turf || typeof consultarRestricoesObra !== "function") {
    _ambStatus(
      "Bibliotecas de consulta não carregadas (verifique a conexão).",
      true,
    );
    return;
  }
  const key = lat.toFixed(5) + "," + lng.toFixed(5);
  if (_ambLastKey === key) return;
  _ambLastKey = key;
  _ambStatus(
    "Consultando restrições… (várias camadas, pode levar alguns segundos)",
  );
  const box = document.getElementById("ambResultado");
  try {
    // Imóvel CAR (SICAR): consulta INFORMATIVA (fora do critério de restrição
    // ambiental). Consultada SEMPRE — todo ponto de MG pode cair em um imóvel
    // cadastrado; o resultado traz o nº do CAR/situação e o perímetro.
    const [res, car] = await Promise.all([
      consultarRestricoesObra(lat, lng),
      typeof consultarImovelCAR === "function"
        ? consultarImovelCAR(lat, lng)
        : Promise.resolve(null),
    ]);
    if (_ambLastKey !== key) return; // consulta mais nova em andamento
    const errosTodos = res.length > 0 && res.every((r) => r.erro);
    _limparCamadasAmb();
    if (errosTodos) {
      _ambLastKey = "";
      _ambUltimo = null;
      if (box) box.innerHTML = "";
      _ambStatus(
        "Não foi possível consultar a restrição ambiental (verifique conexão/camadas).",
        true,
      );
      return;
    }
    restricaoLayerAmb = desenharRestricoesNoMapa(window.L, mapaAmb, res);
    carLayerAmb = desenharCARNoMapa(car);
    _ambUltimo = { lat, lng, res, car };
    if (box) box.innerHTML = _htmlResultadoAmb(lat, lng, res, car);
    const comErro = res.filter((r) => r.erro).length;
    _ambStatus(
      comErro ? `${comErro} camada(s) falharam — resultado parcial.` : "",
      comErro > 0,
    );
  } catch (e) {
    _ambLastKey = "";
    _ambStatus((e && e.message) || "Falha na consulta de restrições.", true);
  }
}

/* Resultado da última análise desta sessão, no formato que os Textos
   Padrão consomem: { coord, unidade } — ou null se nada foi consultado.

   É a ÚNICA porta para _ambUltimo fora daqui. Os Textos Padrão precisam
   só de dois valores, e expor o objeto cru amarraria aquele arquivo ao
   formato de retorno do geo.js.

   `unidade` sai apenas de camadas de Unidade de Conservação (tipoNome),
   não de qualquer área intersectada: o placeholder {unidade} nos textos
   quer o nome da UC, e uma APP ou terra quilombola cairia errado ali.
   Com mais de uma UC no ponto, os nomes vão separados por " e " — é o que
   o texto de indeferimento precisa dizer. */
function ambientalUltimo() {
  if (!_ambUltimo) return null;
  const nomes = [];
  for (const cam of _ambUltimo.res || []) {
    if (cam.erro || cam.tipoNome !== "Unidade de Conservação") continue;
    for (const a of cam.areas || [])
      if (a.nome && !nomes.includes(a.nome)) nomes.push(a.nome);
  }
  return {
    coord: `(${_ambUltimo.lat.toFixed(6)}, ${_ambUltimo.lng.toFixed(6)})`,
    unidade: nomes.length ? nomes.join(" e ") : null,
  };
}

// Nomes das camadas que falharam, para o aviso de consulta incompleta.
// Três é o suficiente para o atendente reconhecer a fonte sem transformar
// o banner em lista; o resto vira contagem (os chips abaixo trazem todas).
function _listaCamadasErro(erros) {
  const nomes = erros.map((r) => _escHtml(r.rotulo));
  if (nomes.length <= 3) return nomes.join(", ");
  return nomes.slice(0, 3).join(", ") + ` e mais ${nomes.length - 3}`;
}

function _htmlResultadoAmb(lat, lng, res, car) {
  const det = detalhesRestricoes(res);
  const dentros = res.filter((r) => r.dentro);
  const erros = res.filter((r) => r.erro);
  const foraQtd = res.length - dentros.length - erros.length;
  let html = `<p class="mapa-hint" style="margin-top:12px">Ponto consultado: ${lat.toFixed(6)}, ${lng.toFixed(6)}</p>`;
  if (dentros.length) {
    // O banner fica só com o TÍTULO: a frase de abrangência foi para dentro
    // do card de documentos (restricaoDocsHTML), p/ o resultado ser lido como
    // um texto contínuo em vez de caixas soltas.
    html += alertHTML(
      "warn",
      `<strong>${_escHtml(RESTRICAO_AVISO_TITULO)}</strong>`,
    );
    // ctx leva { lat, lng } (placeholder {coord} do texto de APP) e o
    // cenário zona/rede (redação da Unidade de Conservação).
    html += restricaoDocsHTML(det, {
      lat,
      lng,
      zona: _ambCenario.zona,
      rede: _ambCenario.rede,
    });
  } else if (erros.length) {
    /* Camada que falhou NÃO é camada sem interseção.

       Antes este ramo caía no banner verde: com o Sisema pendurando a
       camada de Unidade de Conservação, um ponto DENTRO do Parque
       Estadual da Serra do Rola-Moça era apresentado como "nenhuma
       restrição encontrada" — o erro só aparecia num chip cinza no fim
       do bloco. É um falso negativo que o atendente não tem como
       perceber, e ele decide a ligação em cima disso. Sem resposta de
       todas as camadas, a consulta é INCONCLUSIVA, não negativa. */
    html += alertHTML(
      "warn",
      `<strong>Consulta incompleta — não é possível afirmar que o ponto está livre de restrição.</strong> ` +
        `As demais camadas não apresentaram interseção, mas ${_listaCamadasErro(erros)} ` +
        `não respondeu(ram). Refaça a consulta em alguns instantes; se persistir, ` +
        `a fonte está indisponível e a verificação dessa(s) camada(s) precisa ser feita à parte.`,
    );
  } else {
    html += alertHTML(
      "ok",
      "<strong>Nenhuma restrição ambiental encontrada</strong> nas camadas consultadas para o ponto informado.",
    );
  }
  html += _htmlCAR(car);
  // Chips só das camadas relevantes (interseção ou erro) — com as APPs
  // hídricas por URFBio a lista completa passa de 20 camadas.
  const chips = []
    .concat(
      dentros.map(
        (r) =>
          `<span class="chip chip-on" title="${_escHtml(r.typeName)}">${_escHtml(r.rotulo)}: DENTRO</span>`,
      ),
    )
    .concat(
      erros.map(
        (r) =>
          `<span class="chip chip-err" title="${_escHtml(r.typeName)}">${_escHtml(r.rotulo)}: ${_escHtml(r.erro)}</span>`,
      ),
    );
  if (foraQtd > 0)
    chips.push(
      `<span class="chip chip-off">${foraQtd} camada(s) consultada(s) sem interseção</span>`,
    );
  html += `<div class="restricao-chips">${chips.join("")}</div>`;
  return html;
}

// Bloco informativo do imóvel CAR (SICAR). Retorna "" quando a consulta não
// rodou (car == null). Distingue: erro de consulta, ponto fora de qualquer
// imóvel, e ponto dentro (com nº do CAR/situação e, se houver, a área em ha).
// É INFORMATIVO — não entra no critério de restrição ambiental.
function _htmlCAR(car) {
  if (!car) return "";
  const linha = (txt, cor) =>
    `<p class="mapa-hint" style="margin:8px 0 0${cor ? ";color:" + cor : ""}">${txt}</p>`;
  if (car.erro) {
    return linha(
      "Cadastro Ambiental Rural (CAR): não foi possível consultar o imóvel (" +
        _escHtml(car.erro) +
        ").",
      "var(--cmg-neutral-500)",
    );
  }
  if (!car.dentro) {
    return linha(
      "Cadastro Ambiental Rural (CAR): o ponto não está dentro de um imóvel cadastrado.",
    );
  }
  const p = car.props || {};
  const area =
    p.num_area != null && String(p.num_area).trim() !== ""
      ? Number(String(p.num_area).replace(",", "."))
      : null;
  const areaTxt =
    area != null && !isNaN(area)
      ? ` — ${area.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ha`
      : "";
  return (
    `<p class="mapa-hint" style="margin:8px 0 0">Cadastro Ambiental Rural (CAR) — ` +
    `<strong>${_escHtml(car.nome || "imóvel identificado")}</strong>${areaTxt} ` +
    `<span style="color:var(--cmg-text-muted)">(informativo)</span></p>`
  );
}

/* ============================================================
   KML/KMZ importado — consulta em lote e exportação.

   O arquivo é lido por kml.js (window.gsKml), as feições são
   consultadas de uma vez por consultarRestricoesFeicoes (geo.js) e o
   resultado vira uma tabela por feição. A exportação devolve o MESMO
   arquivo (mesmo formato) com uma pasta "Restrições ambientais" a mais.

   As áreas de restrição do arquivo ocupam a mesma camada do mapa
   (restricaoLayerAmb) e a mesma legenda da consulta de um ponto: as
   cores vêm de detalhesRestricoes nos dois casos, então mapa, legenda,
   tabela e arquivo exportado batem. Consultar um ponto depois substitui
   o desenho das áreas, mas as feições do arquivo e a tabela continuam.
   ============================================================ */
let kmlLayerAmb = null;
let _ambKml = null; // { arquivo, res }
let _ambKmlToken = 0; // descarta resultado de importação já substituída
const PANE_KML_ANALISE = "kmlAnalise";
const COR_KML_CONSULTANDO = "#1565C0";

const _TIPO_GEOM_KML = {
  Point: "Ponto",
  LineString: "Linha",
  Polygon: "Polígono",
  GeometryCollection: "Múltipla",
};
const _rotuloFeicaoKml = (f) =>
  (f.properties && f.properties.nome) || `Sem nome ${f.properties.idx + 1}`;

function _limparKmlAmb() {
  _ambKmlToken++;
  _ambKml = null;
  if (mapaAmb && kmlLayerAmb) mapaAmb.removeLayer(kmlLayerAmb);
  kmlLayerAmb = null;
  const box = document.getElementById("ambKml");
  if (box) box.innerHTML = "";
}

// Feições do arquivo no mapa, na cor da situação (SITUACOES, geo.js) que
// `situacaoDe(idx)` devolve; azul enquanto a consulta não terminou
// (situacaoDe null). O traço mais grosso as separa das áreas de restrição.
function _desenharFeicoesKml(feicoes, situacaoDe) {
  const cor = (f) =>
    situacaoDe ? SITUACOES[situacaoDe(f.properties.idx)].cor : COR_KML_CONSULTANDO;
  return window.L.geoJSON(
    { type: "FeatureCollection", features: feicoes },
    {
      pane: PANE_KML_ANALISE,
      pointToLayer: (f, ll) =>
        window.L.circleMarker(ll, {
          pane: PANE_KML_ANALISE,
          radius: 6,
          color: "#ffffff",
          weight: 2,
          fillColor: cor(f),
          fillOpacity: 1,
        }),
      style: (f) => ({ color: cor(f), weight: 3, opacity: 0.95, fillOpacity: 0.08 }),
      onEachFeature: (f, lyr) => lyr.bindPopup(_escHtml(_rotuloFeicaoKml(f))),
    },
  ).addTo(mapaAmb);
}

function _coordFeicaoKml(f) {
  const g = f.geometry;
  if (g.type !== "Point") return "—";
  return `${g.coordinates[1].toFixed(6)}, ${g.coordinates[0].toFixed(6)}`;
}

function _htmlKmlAmb() {
  if (!_ambKml) return "";
  const { arquivo, res } = _ambKml;
  const n = arquivo.feicoes.length;
  let html =
    `<div class="amb-kml">` +
    `<p class="mapa-hint" style="margin-top:12px">Arquivo importado: ` +
    `<strong>${_escHtml(arquivo.nome)}</strong> — ${n} feição(ões)</p>`;
  if (!res) return html + "</div>";

  const det = detalhesRestricoes(res);
  // índice da feição → áreas em que ela cai
  const porFeicao = new Map();
  det.forEach((a) =>
    (a.feicoes || []).forEach((i) => {
      if (!porFeicao.has(i)) porFeicao.set(i, []);
      porFeicao.get(i).push(a);
    }),
  );
  const erros = res.filter((r) => r.erro);
  const truncadas = res.filter((r) => r.truncado);
  if (porFeicao.size) {
    html += alertHTML(
      "warn",
      `<strong>${porFeicao.size} de ${n} feição(ões) do arquivo em área de restrição ambiental.</strong>`,
    );
  } else if (erros.length || truncadas.length) {
    html += alertHTML(
      "warn",
      `<strong>Consulta incompleta — não é possível afirmar que o arquivo está livre de restrição.</strong> ` +
        `As demais camadas não apresentaram interseção, mas ${_listaCamadasErro(erros.concat(truncadas))} ` +
        `não respondeu(ram) por completo. Refaça a importação em alguns instantes.`,
    );
  } else {
    html += alertHTML(
      "ok",
      `<strong>Nenhuma restrição ambiental encontrada</strong> para as ${n} feição(ões) do arquivo nas camadas consultadas.`,
    );
  }

  const linhas = arquivo.feicoes.map((f) => {
    const i = f.properties.idx;
    const areas = porFeicao.get(i) || [];
    const restr = areas.length
      ? areas
          .map(
            (a) =>
              `<span class="mapa-legenda-cor" style="background:${a.cor}"></span>` +
              _escHtml(a.nome ? `${a.rotulo}: ${a.nome}` : a.rotulo),
          )
          .join("<br>")
      : `<span class="amb-kml-livre">—</span>`;
    return (
      `<tr${areas.length ? ' class="em-restricao"' : ""}>` +
      `<td>${i + 1}</td>` +
      `<td>${_escHtml(_rotuloFeicaoKml(f))}</td>` +
      `<td>${_TIPO_GEOM_KML[f.geometry.type] || f.geometry.type}</td>` +
      `<td>${_coordFeicaoKml(f)}</td>` +
      `<td>${restr}</td></tr>`
    );
  });
  html +=
    `<div class="amb-kml-tabela-wrap"><table class="amb-kml-tabela">` +
    `<thead><tr><th>#</th><th>Feição</th><th>Tipo</th><th>Coordenada</th><th>Restrição</th></tr></thead>` +
    `<tbody>${linhas.join("")}</tbody></table></div>`;

  const chips = erros
    .map(
      (r) =>
        `<span class="chip chip-err" title="${_escHtml(r.typeName)}">${_escHtml(r.rotulo)}: ${_escHtml(r.erro)}</span>`,
    )
    .concat(
      truncadas.map(
        (r) =>
          `<span class="chip chip-err" title="${_escHtml(r.typeName)}">${_escHtml(r.rotulo)}: resultado parcial (muitas feições na área)</span>`,
      ),
    );
  if (chips.length)
    html += `<div class="restricao-chips">${chips.join("")}</div>`;

  const ext = arquivo.tipo === "kmz" ? "KMZ" : "KML";
  html +=
    `<div class="mapa-toolbar">` +
    `<button type="button" data-amb-kml="exportar">⬇ Exportar ${ext} com as restrições</button>` +
    `<button type="button" class="secondary" data-amb-kml="fechar">Fechar arquivo</button>` +
    `</div></div>`;
  return html;
}

async function importarKmlAmb(file) {
  if (!file) return;
  initMapaAmbiental();
  if (!mapaAmb) return;
  if (!window.gsKml || typeof consultarRestricoesFeicoes !== "function") {
    _ambStatus("Módulo de KML não carregado.", true);
    return;
  }
  _limparKmlAmb();
  const token = _ambKmlToken;
  const box = document.getElementById("ambKml");
  _ambStatus(`Lendo ${file.name}…`);
  let arquivo;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    arquivo = await window.gsKml.lerArquivo(file.name, bytes);
  } catch (e) {
    _ambStatus((e && e.message) || "Não foi possível ler o arquivo.", true);
    return;
  }
  if (token !== _ambKmlToken) return;
  if (!arquivo.feicoes.length) {
    _ambStatus(
      "O arquivo não tem pontos, linhas ou polígonos com coordenadas.",
      true,
    );
    return;
  }
  // Camada subida pelo botão também fica fixa no mapa (só neste navegador,
  // com aviso para encaminhar ao administrador — ver camadas.js).
  if (typeof adicionarCamadaLocal === "function") adicionarCamadaLocal(arquivo);
  _ambKml = { arquivo, res: null };
  kmlLayerAmb = _desenharFeicoesKml(arquivo.feicoes, null);
  try {
    mapaAmb.fitBounds(kmlLayerAmb.getBounds(), { padding: [30, 30], maxZoom: 17 });
  } catch (e) {}
  if (box) box.innerHTML = _htmlKmlAmb();
  _ambStatus("Consultando restrições do arquivo…");
  let res;
  try {
    res = await consultarRestricoesFeicoes(arquivo.feicoes, (feitas, total) => {
      if (token === _ambKmlToken)
        _ambStatus(
          `Consultando restrições do arquivo… ${feitas} de ${total} consultas`,
        );
    });
  } catch (e) {
    if (token === _ambKmlToken)
      _ambStatus((e && e.message) || "Falha na consulta de restrições.", true);
    return;
  }
  if (token !== _ambKmlToken) return;
  if (res.every((r) => r.erro && !r.dentro)) {
    _ambStatus(
      "Não foi possível consultar a restrição ambiental (verifique conexão/camadas).",
      true,
    );
    return;
  }
  _ambKml.res = res;
  // O resultado do arquivo passa a ser o que o mapa e a legenda mostram; o
  // texto da consulta de um ponto sai para não descrever outro desenho.
  _limparCamadasAmb();
  _ambLastKey = "";
  _ambUltimo = null;
  const boxPonto = document.getElementById("ambResultado");
  if (boxPonto) boxPonto.innerHTML = "";
  restricaoLayerAmb = desenharRestricoesNoMapa(window.L, mapaAmb, res);
  // Situação de cada feição: a pior das áreas em que cai; fora de toda área,
  // liberada — ou indefinida, se alguma camada não respondeu por completo.
  const situacoes = new Map();
  detalhesRestricoes(res).forEach((a) =>
    (a.feicoes || []).forEach((i) =>
      situacoes.set(i, (situacoes.get(i) || []).concat(a.situacao)),
    ),
  );
  const completa = !res.some((r) => r.erro || r.truncado);
  const situacaoDe = (i) =>
    situacoes.has(i)
      ? piorSituacao(situacoes.get(i))
      : completa
        ? "liberado"
        : "indefinido";
  mapaAmb.removeLayer(kmlLayerAmb);
  kmlLayerAmb = _desenharFeicoesKml(arquivo.feicoes, situacaoDe);
  if (box) box.innerHTML = _htmlKmlAmb();
  const comErro = res.filter((r) => r.erro || r.truncado).length;
  _ambStatus(
    comErro ? `${comErro} camada(s) com resultado parcial.` : "",
    comErro > 0,
  );
}

async function exportarKmlAmb() {
  if (!_ambKml || !_ambKml.res) return;
  const { arquivo, res } = _ambKml;
  const areas = detalhesRestricoes(res).map((a) => ({
    ...a,
    feicoesNomes: (a.feicoes || []).map((i) =>
      _rotuloFeicaoKml(arquivo.feicoes[i]),
    ),
  }));
  const incompletas = res
    .filter((r) => r.erro || r.truncado)
    .map((r) => r.rotulo);
  let saida;
  try {
    saida = await window.gsKml.montarSaida(arquivo, areas, {
      data: new Date().toLocaleString("pt-BR"),
      incompletas,
    });
  } catch (e) {
    _ambStatus((e && e.message) || "Não foi possível gerar o arquivo.", true);
    return;
  }
  const tipo =
    arquivo.tipo === "kmz"
      ? "application/vnd.google-earth.kmz"
      : "application/vnd.google-earth.kml+xml";
  const url = URL.createObjectURL(new Blob([saida.bytes], { type: tipo }));
  const a = document.createElement("a");
  a.href = url;
  a.download = saida.nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Chamado pelo botão "Limpar" do simulador: remove pino, contornos,
// legenda e resultado, e permite reconsultar a mesma coordenada.
function limparAmbiental() {
  _ambLastKey = "";
  _ambUltimo = null; // sem resultado em cache: switches não têm o que re-render
  clearTimeout(_ambDebounce);
  _limparKmlAmb();
  _limparCamadasAmb();
  if (mapaAmb && marcadorAmb) {
    mapaAmb.removeLayer(marcadorAmb);
    marcadorAmb = null;
  }
  ["amb_lat", "amb_lon", "amb_utm"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = "";
  });
  const box = document.getElementById("ambResultado");
  if (box) box.innerHTML = "";
  _ambStatus("");
}
window.limparAmbiental = limparAmbiental;

document.addEventListener("DOMContentLoaded", () => {
  // Switches de cenário (Zona / Rede): alternam e re-renderizam na hora.
  Object.keys(_AMB_SWITCHES).forEach((id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    const [campo, ligado, desligado] = _AMB_SWITCHES[id];
    btn.addEventListener("click", () => {
      const on = btn.dataset.state === "checked";
      _aplicarCenarioAmb(campo, on ? desligado : ligado);
    });
  });
  // Digitação de coordenada no simulador → sincroniza com debounce (600 ms,
  // como no BT). O dispatch de input feito por aplicarCoordDoMapa também cai
  // aqui, mas a deduplicação por _ambLastKey evita consulta dupla.
  ["lat_input", "lon_input"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", () => {
      clearTimeout(_ambDebounce);
      _ambDebounce = setTimeout(sincronizarAmbientalDoFormulario, 600);
    });
  });
  // Lat/long da própria aba: mesma normalização vírgula→ponto da análise de
  // carga (normalizarEntrada) + debounce para pino/consulta.
  ["amb_lat", "amb_lon"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener("input", () => {
      el.value = el.value.replace(",", ".");
      clearTimeout(_ambDebounce);
      _ambDebounce = setTimeout(aplicarCoordDosCamposAmb, 600);
    });
  });
  // UTM da própria aba (sem normalização de vírgula: pode ser separador).
  const utmEl = document.getElementById("amb_utm");
  if (utmEl)
    utmEl.addEventListener("input", () => {
      clearTimeout(_ambDebounce);
      _ambDebounce = setTimeout(aplicarCoordDoUtmAmb, 600);
    });
  // Importação de KML/KMZ: o botão abre o seletor; o input é zerado depois
  // de cada leitura para que reimportar o mesmo arquivo dispare de novo.
  const btnKml = document.getElementById("btnImportarKml");
  const inpKml = document.getElementById("ambKmlArquivo");
  if (btnKml && inpKml) {
    btnKml.addEventListener("click", () => inpKml.click());
    inpKml.addEventListener("change", () => {
      const f = inpKml.files && inpKml.files[0];
      inpKml.value = "";
      importarKmlAmb(f);
    });
  }
  const boxKml = document.getElementById("ambKml");
  if (boxKml)
    boxKml.addEventListener("click", (e) => {
      const b = e.target.closest("[data-amb-kml]");
      if (!b) return;
      if (b.dataset.ambKml === "exportar") {
        b.disabled = true;
        exportarKmlAmb().finally(() => (b.disabled = false));
      } else if (b.dataset.ambKml === "fechar") {
        _limparKmlAmb();
        _limparCamadasAmb();
        _ambStatus("");
      }
    });
  const btn = document.getElementById("btnConsultarAmb");
  if (btn)
    btn.addEventListener("click", () => {
      const c =
        lerCoordenadaAmb() ||
        (utmEl && utmStringParaLatLon(utmEl.value)) ||
        lerCoordenadaFormulario();
      if (!c) {
        _ambStatus(
          "Informe uma coordenada válida (lat/long ou UTM) ou clique no mapa.",
          true,
        );
        return;
      }
      _ambLastKey = ""; // força reconsulta manual
      _atualizarCamposAmb(c.lat, c.lng);
      moverMarcadorAmb(c.lat, c.lng);
      consultarAmbiental(c.lat, c.lng);
    });
});
