# Análise Ambiental: alterações de 20/10 a 03/12/2026

Lista das mudanças na aba Análise Ambiental do `simulador_carga`, em ordem cronológica, para replicar em outro projeto. Cada item diz **o que** mudou, **onde** e os **detalhes que importam** para reproduzir. Os commits citados são deste repositório: `git show <hash>` mostra o diff completo.

## Visão geral

| Data | Commit | Mudança | Arquivos |
| --- | --- | --- | --- |
| 20/10 | `5f72d6a`, `648eaf8` | Nova camada de restrição: Área Embargada pelo Sisema (impeditiva) | `geo.js` |
| 11/11 | `fd65c1b` | Importar KML/KMZ, consulta em lote de todas as feições, exportar o arquivo com as restrições | `kml.js` (novo), `geo.js`, `map.js`, `index.html`, `estilo.css` |
| 26/11 | `a398cba` | Camadas fixas sempre visíveis no mapa (pasta `camadas/` + camadas locais do navegador) | `camadas.js` (novo), `camadas/`, `kml.js`, `map.js`, `index.html`, `estilo.css`, `.gitattributes`, `README.md` |
| 27/11 | `c29fe82` | Contorno das 27 UFs no mapa | `camadas.js`, `camadas/limites-estados.geojson`, `README.md` |
| 02/12 | `958e3af`, `5f46b5d` | Nova camada fixa publicada: `Matrícula n° 5.059.kmz` (só dados) | `camadas/` |
| 03/12 | `842176b` | Cores padronizadas pela situação da ligação (verde/amarelo/vermelho/cinza) | `geo.js`, `camadas.js`, `kml.js`, `map.js`, `estilo.css` |
| 10/12 | (a commitar) | Camadas fixas num arquivo só: `Camadas Unificadas.kmz` na raiz, uma camada por pasta de topo | `camadas.js`, `kml.js`, `camadas/`, `README.md` |

Dependências usadas em tudo: **Leaflet** (`window.L`) e **Turf 6.5** (`window.turf`: `point`, `booleanPointInPolygon`, `booleanIntersects`, `bbox`). Não entrou nenhuma biblioteca nova: o ZIP do KMZ é lido e gravado à mão.

---

## 1. Área Embargada pelo Sisema (20/10)

Nova entrada em `SISEMA_CAMADAS` (`geo.js`):

```js
{
  id: "embargo",
  rotulo: "Área Embargada pelo Sisema",
  typeName: "IDE:ide_2304_mg_areas_embargadas_sisema_pol",
  tipoNome: "Área Embargada pelo Sisema",
  documentos: DOC_AREA_EMBARGADA,
  nomeFeicao: (p) => {
    const ai = p && p.num_ai != null ? String(p.num_ai).trim() : "";
    return ai ? "Auto de Infração nº " + ai : null;
  },
}
```

- Camada do catálogo IDE-Sisema (Fiscalização Ambiental › Áreas Embargadas), com cerca de 11,5 mil polígonos e atualização mensal. A feição não tem nome: o rótulo é o nº do auto de infração (`num_ai`).
- **É impeditiva.** A primeira versão (`5f72d6a`) pedia o Termo de Desembargo. A versão final (`648eaf8`) troca isso por uma mensagem de recusa: `bullets: []` e só uma `nota`:
  > Em atendimento à sua solicitação, identificamos que o ponto para a ligação de energia elétrica encontra-se em área embargada pelo órgão ambiental estadual (Sisema), conforme Auto de Infração indicado acima. Sendo assim não podemos realizar o fornecimento de energia elétrica a essa unidade consumidora.

## 2. Importar KML/KMZ, consulta em lote e exportação (11/11)

### Interface (`index.html`, `map.js`, `estilo.css`)

- Ao lado de "Consultar restrição ambiental" entra o botão `#btnImportarKml` ("📂 Importar KML/KMZ"), que abre um `<input type="file" id="ambKmlArquivo" hidden>` com `accept=".kml,.kmz,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz"`.
- Abaixo do mapa entra `<div id="ambKml">`, com o nome do arquivo, um alerta de resumo, a tabela por feição e o botão de exportar.
- `<script src="kml.js">` entra depois do `geo.js`. Ordem final: `geo.js`, `core.js`, `kml.js`, `camadas.js`, `map.js`.
- Fluxo em `map.js` (`importarKmlAmb(file)`):
  1. Um **token** (`_ambKmlToken`) descarta o resultado de uma importação que já foi substituída por outra.
  2. `gsKml.lerArquivo(nome, bytes)` lê o arquivo. As feições são desenhadas em azul e o mapa é enquadrado nelas com `fitBounds` (maxZoom 17).
  3. `consultarRestricoesFeicoes(feicoes, aoProgredir)` faz a consulta, com o progresso no status ("… X de Y consultas").
  4. Com o resultado, o mapa desenha as áreas de restrição (`desenharRestricoesNoMapa`), e o resultado da consulta por ponto é limpo.
  5. A tabela mostra `# | Feição | Tipo | Coordenada | Restrição`, com as linhas em restrição destacadas (`tr.em-restricao`). Ela rola dentro de uma caixa de no máximo 360 px, com cabeçalho fixo (sticky).
  6. O alerta diz "N de M feições em restrição", ou "consulta incompleta" (se alguma camada falhou ou foi truncada), ou "nenhuma restrição".
- As feições do arquivo ficam num pane próprio, `kmlAnalise` (z-index 460).
- **Exportar** (`exportarKmlAmb`): monta a lista de áreas (`detalhesRestricoes`, mais `feicoesNomes`), chama `gsKml.montarSaida(arquivo, areas, { data, incompletas })` e baixa o resultado com um `Blob` e um `<a download>`. O tipo é `application/vnd.google-earth.kmz` ou `application/vnd.google-earth.kml+xml`.

### `kml.js` (arquivo novo, sem dependências)

Roda no navegador (`window.gsKml`) e no Node (`module.exports`, com o `DOMParser` injetado).

- **ZIP**: `lerZip` lê pelo diretório central, porque com o bit 3 ligado o cabeçalho local vem zerado. Usa `DecompressionStream("deflate-raw")`. Nomes de entrada saem em UTF-8 quando o flag 0x800 está ligado, senão em windows-1252. ZIP64 é recusado com mensagem clara. `gravarZip` usa `CompressionStream("deflate-raw")` e CRC-32 próprio: o `.kml` vai com deflate e as imagens vão "stored".
- **Encoding**: lê a declaração `<?xml encoding=…?>` (há KML antigo em ISO-8859-1) e grava sempre em UTF-8, com a declaração corrigida.
- **KML → GeoJSON** (`extrairFeicoes`): gera uma Feature por Placemark, com Point, LineString, Polygon (com buracos) ou um GeometryCollection para MultiGeometry. Percorre o DOM pelo `localName`, para não depender de prefixo (`kml:`, `gx:`).
- **Arquivo principal do KMZ**: o `doc.kml` da raiz ou, na falta dele, o primeiro `.kml` (a regra do Google Earth).
- **Saída** (`montarSaida`): o KML original **não é reserializado**. O texto importado ganha só uma `<Folder xmlns="http://www.opengis.net/kml/2.2">` "Restrições ambientais", inserida antes do último `</Document>`. Sem `<Document>`, o conteúdo da raiz é envolvido num. No KMZ, as outras entradas voltam byte a byte. O nome de saída é `<original>_restricoes.kml|kmz`.
- A pasta sai **mesmo sem nenhuma área**: a descrição registra a data da consulta, quantas áreas foram encontradas e, se for o caso, "ATENÇÃO: consulta incompleta: …". Cada área vira um Placemark com o estilo inline (não por id, para não colidir com os estilos do original) e uma descrição com Tipo, Área e Feições do arquivo nesta área.

### Consulta em lote (`geo.js`, `consultarRestricoesFeicoes`)

Consultar 64 camadas por ponto custaria 64 × N requisições: 30 postes dariam cerca de 2.000. Em vez disso:

- As feições são amostradas e agrupadas em **células de 0,01° (~1,1 km)**. Linhas e anéis são densificados a cada 5e-4° (~50 m). Um polígono ocupa todas as células da sua caixa, porque uma restrição pode estar inteira no interior dele.
- Cada camada é consultada **uma vez por célula**, com a caixa justa das amostras mais uma margem de 8e-4° (`_urlWfsBbox(cam, bbox, maxFeatures)`).
- Limites: no máximo 40 células, senão a consulta para com "divida o arquivo". Cada requisição traz no máximo 1.000 feições; se bater no teto, a camada sai marcada `truncado` em vez de dada como livre.
- O teste geométrico é local: ponto-em-polígono para pontos e `booleanIntersects` para linhas e polígonos. Uma rede que atravessa uma APP entre dois postes também está em APP.
- Áreas repetidas entre células são deduplicadas pelo `id`. Antes do teste fino há um filtro por caixa.
- O retorno tem **o mesmo formato** de `consultarRestricoesObra` (uma entrada por camada, com `areas`), para reaproveitar `detalhesRestricoes`, o desenho e a legenda. Cada área tem também `feicoes: [índices]`. Uma camada pode ter `dentro` e `erro` ao mesmo tempo, com a indicação "(k de n trechos)".
- Na CSP, `'unsafe-eval'` continua necessário por causa do bundle do Turf.

## 3. Camadas fixas (26/11)

Arquivos KML/KMZ que ficam **sempre visíveis** no mapa: loteamentos com projeto aprovado, áreas com decisão judicial etc. Clicar numa feição abre um balão com o que o arquivo traz.

### Duas origens (`camadas.js`)

- **Publicadas**: os arquivos em `camadas/`, listados em `camadas/camadas.json` (`{ "arquivos": [ ... ] }`), porque um site estático não lista diretórios. Valem para todos os usuários. Quem publica é o administrador, pelo git.
- **Locais**: o arquivo importado pelo botão do item 2 também vira camada fixa, mas **só naquele navegador**. O texto do KML fica no `localStorage`, chave `gs.camadasLocais.v1`, com todo acesso em try/catch.
  - Enquanto houver camada local, aparece um aviso: "Encaminhe o arquivo ao administrador para publicá-lo no git".
  - Reimportar um arquivo com o mesmo nome substitui a versão anterior.
  - Quando o arquivo é publicado com o mesmo nome (sem diferenciar maiúsculas, espaços nem extensão), a cópia local sai sozinha.
  - Cada camada local pode ser removida por um botão.
- Um painel `<div id="ambCamadas">` abaixo do mapa mostra quantas camadas estão no mapa, quais falharam ao carregar e as camadas locais.

### Balão (popup)

- Mostra o nome da camada, um selo "local — não publicada", o título, a descrição, a descrição das pastas que contêm o Placemark e uma tabela de dados estendidos. Nos KMZ de loteamento, o empreendedor e a observação vêm justamente da descrição da pasta.
- O `kml.js` passou a extrair, por feição, `descricao`, `dados` (o `ExtendedData`: `SimpleData`, que é o padrão do CAR, e `Data/value` com `displayName` sem tags) e `contexto` (as Folder/Document ancestrais que têm descrição).
- A descrição em HTML passa por uma **lista branca** de tags (b, i, br, p, table, ul, li, h1–h6, font…) e de atributos (só `colspan` e `rowspan` numéricos). Links só com `http(s)`, abertos com `target=_blank rel=noopener`. Não passam `<img>`, `<script>` nem `<style>`. Texto puro é escapado e mantém as quebras de linha.

### Panes do Leaflet (ordem de empilhamento)

| Pane | z-index | Conteúdo |
| --- | --- | --- |
| `overlayPane` (padrão) | 400 | Áreas de restrição consultadas |
| `limitesEstados` | 420 | Contorno das UFs (sem clique: `pointer-events: none`) |
| `camadasFixas` | 450 | Camadas fixas (acima das restrições, senão uma UC enorme impede clicar no loteamento) |
| `kmlAnalise` | 460 | Feições do KML em análise |
| `markerPane` | 600 | Pino do ponto consultado |

O clique numa camada fixa continua chegando ao mapa (`bubblingMouseEvents`): ele abre o balão **e** consulta a restrição daquele ponto.

### Outros

- `.gitattributes`: `*.kmz binary`, para o git não converter fim de linha.
- `README.md`: seção "Camadas fixas da Análise Ambiental", explicando como publicar (copiar o arquivo para `camadas/`, acrescentar o nome no `camadas.json` e fazer push).

## 4. Contorno das 27 UFs (27/11)

- Arquivo estático `camadas/limites-estados.geojson`, gerado a partir da malha do IBGE em qualidade máxima (`servicodados.ibge.gov.br/api/v3/malhas/paises/BR?intrarregiao=UF`). Fica gravado no repositório para não depender do IBGE em tempo de uso. Não entra no `camadas.json`.
- São duas linhas com o mesmo traçado, para ler tanto no satélite quanto no mapa de ruas: um halo preto (`#000000`, peso 4, opacidade 0,45) e uma linha amarela (`#FFD600`, peso 1,6). Sem preenchimento e sem clique (`interactive: false`), no pane `limitesEstados`.
- É carregado em paralelo com as camadas publicadas (`Promise.all`). Uma falha entra na lista "Não carregaram".

## 5. Nova camada publicada (02/12)

`camadas/Matrícula n° 5.059.kmz` (OF MPMG 1137/2026 – Taiobeiras), com o nome acrescentado ao `camadas.json`. A descrição traz "Não realizar conexões no parcelamento irregular" e o texto para o indeferimento, por isso a camada sai **vermelha** na regra do item 6.

## 6. Cores padronizadas pela situação (03/12)

Uma única escala de cores, a **situação da ligação**, vale para todo desenho do mapa e para o KML exportado. Antes, as áreas de restrição usavam um rodízio de 5 cores, as camadas fixas usavam as cores do próprio KMZ e as feições importadas eram azuis ou magenta.

```js
// geo.js
const SITUACOES = {
  liberado:     { cor: "#1EFF8C", rotulo: "Passível de conexão" },    // verde digital
  condicionado: { cor: "#FFC107", rotulo: "Conexão condicionada" },   // warning/500
  impeditivo:   { cor: "#C8303F", rotulo: "Conexão não permitida" },  // erro/500
  indefinido:   { cor: "#B1B9B7", rotulo: "Situação não informada" }, // neutra/300
};
// Com várias situações, vale a pior: liberado < indefinido < condicionado < impeditivo
function piorSituacao(lista) { … }
```

### Áreas de restrição (`geo.js`)

- `DOC_AREA_EMBARGADA` e `DOC_RL_AVERBADA` ganharam `impeditiva: true`.
- `situacaoRestricao(documentos)` devolve `impeditivo` quando `documentos.impeditiva` é verdadeiro e `condicionado` em todos os outros casos (UC, APP, TI, TQ, RPPN, RL proposta ou aprovada e não averbada).
- `detalhesRestricoes` passou a devolver `situacao`, `situacaoRotulo` e `cor` por área, no lugar de `CORES_RESTRICAO[i % 5]`, que foi removido. A legenda, o desenho e a tabela do KML continuam lendo `a.cor`.

### Camadas fixas (`camadas.js`)

A situação é **por arquivo**, lida no texto que ele traz: nome do arquivo, descrições dos Placemarks e das pastas. O texto é normalizado (minúsculas, sem acento) e a primeira regra que casar, nesta ordem, vence:

| Situação | Termos (regex sobre o texto normalizado) |
| --- | --- |
| impeditivo | `nao realizar conex`, `nao (e )?possivel (a )?(conex\|ligac\|liber)`, `nao podemos`, `sem projeto aprovado`, `irregular`, `embargad` |
| condicionado | `custo`, `orcamento`, `atencao`, `em analise`, `aguard`, `pendente` |
| liberado | `passive(l\|is) de (conexao\|atendimento)`, `projeto aprovado`, `regularizad`, `\bregular\b`, `nao e parcelamento` |
| indefinido | nenhum termo encontrado |

- As cores próprias do KML deixam de valer. O traço é padronizado (peso 2,5, preenchimento 0,15) e os pontos usam a mesma cor, com borda branca. Por isso a leitura de `<Style>`/`StyleMap` foi **removida** do `kml.js`.
- O balão mostra a situação com um quadradinho de cor (`.cf-popup-situacao`).
- O painel `#ambCamadas` ganhou uma legenda com as 4 cores (`.cf-legenda`). A classe precisa ser diferente de `.mapa-legenda`, porque `atualizarLegendaRestricoes` remove a `.mapa-legenda` que encontrar ao lado do mapa.
- Resultado nos 34 arquivos atuais: 26 verdes, 4 amarelos, 3 vermelhos e 1 cinza (`Futuro loteamento.kmz`, que não tem descrição).

### Feições do KML importado (`map.js`)

- Enquanto a consulta roda, as feições ficam azuis (`#1565C0`).
- Depois, cada feição assume a **pior situação** entre as áreas que toca. Fora de qualquer área ela fica **verde**, ou **cinza** se alguma camada não respondeu por completo (`erro` ou `truncado`), porque aí não dá para afirmar que está livre.
- O traço das feições (peso 3) é mais grosso que o das áreas (peso 2), para diferenciar as duas coisas na mesma cor.

### KML exportado (`kml.js`)

- Cada área sai com a cor da sua situação (linha `ff`, preenchimento com alfa `55`, na ordem `aabbggrr` do KML).
- A descrição de cada área ganhou a linha `Situação: <rótulo>`.

## 7. Camadas fixas num arquivo só (10/12)

As camadas publicadas deixam de ser um KMZ por arquivo em `camadas/` (com a lista `camadas.json`) e passam a vir de **um único arquivo**, `Camadas Unificadas.kmz`, na raiz do site. Para atualizar, o administrador substitui esse arquivo, com o mesmo nome, e faz o push.

- Estrutura esperada: `Document` › uma `Folder` de topo por KMZ original. O nome da pasta é o nome da camada (o que aparece no balão e o que casa com uma camada local de mesmo nome).
- `kml.js`: cada feição ganhou `properties.pasta`, o nome da `<Folder>` mais externa que a contém (`null` fora de pasta).
- `camadas.js` (`_cfCarregarPublicadas`): baixa o arquivo com `cache: "no-cache"` (o nome não muda, então o navegador precisa revalidar), agrupa as feições por `pasta` e desenha cada grupo como uma camada, com a situação calculada só sobre o texto daquele grupo. Placemark fora de pasta entra numa camada com o nome do arquivo.
- Removidos: `camadas/camadas.json` e os 34 `.kmz` de `camadas/`. A pasta fica só com `limites-estados.geojson`.
- Uma falha de carga aparece como "Não carregaram: Camadas Unificadas.kmz".

---

## Checklist para replicar

1. [ ] Camada `embargo` em `SISEMA_CAMADAS`, com `DOC_AREA_EMBARGADA` impeditivo.
2. [ ] Copiar o `kml.js` inteiro: não depende de nada do projeto.
3. [ ] Em `geo.js`: `_urlWfsBbox`, `_partesGeom`, `_celulasDasFeicoes`, `_feicaoTocaRestricao`, `consultarRestricoesFeicoes` e as constantes `LOTE_*`. Exigem `_emParalelo`, `_fetchWfs`, `_erroWfs`, `geometriaCompletaFeicao` e `WFS_PARALELO`, que já existiam.
4. [ ] Na tela: botão, input oculto, `#ambKml`, `#ambCamadas`, a ordem dos `<script>` e o CSS da tabela, das camadas fixas e da legenda.
5. [ ] Em `map.js`: o fluxo `importarKmlAmb` / `exportarKmlAmb`, o pane `kmlAnalise` (460), `iniciarCamadasFixas(mapa)` ao criar o mapa e `adicionarCamadaLocal(arquivo)` ao importar.
6. [ ] Copiar o `camadas.js`, o `camadas/limites-estados.geojson` e o `Camadas Unificadas.kmz` da raiz.
7. [ ] Adicionar `*.kmz binary` no `.gitattributes`.
8. [ ] `SITUACOES`, `piorSituacao` e `situacaoRestricao` em `geo.js`, e `impeditiva: true` nos textos de recusa.
9. [ ] Confirmar que nada mais lê `CORES_RESTRICAO` nem `properties.estilo`.
