# Mapa do simulador: fontes de imagem e limites de uso

Situação em 21/10/2026. Os preços e as cotas foram conferidos nas páginas oficiais nessa data (veja [Fontes](#fontes)).

## Resumo

- A imagem de satélite vem do **Esri World Imagery**, carregada pelo endpoint público `server.arcgisonline.com`, **sem API key**. A camada "Ruas" vem dos tiles padrão do **OpenStreetMap**.
- O projeto **não usa Mapbox** e não está em nenhum free tier. Como nenhum provedor recebe chave, **não existe cota contratada nem painel de consumo**.
- Nenhuma das duas fontes publica um limite numérico para o uso sem chave. Ambas reservam o direito de **bloquear sem aviso**, e o OSM diz explicitamente que serviços comerciais estão mais expostos a isso.
- As **atribuições exibidas hoje estão incompletas** nas duas camadas, e a URL do OSM usa subdomínios `{s}` que não são mais recomendados.
- Recomendação: corrigir as atribuições e a URL do OSM agora. Se o simulador for comercial ou tiver tráfego relevante, migrar o satélite para a Esri com API key (2 milhões de tiles grátis por mês) e o mapa de ruas para um provedor com plano próprio.

## 1. Implementação atual

O mapa é criado em [map.js](../map.js) (linhas 180–202) com Leaflet, na aba Análise Ambiental, e abre centrado na Praça Sete (Belo Horizonte), com zoom 15.

| Camada | Provedor | URL de tiles | maxZoom | Atribuição no código |
| --- | --- | --- | --- | --- |
| Satélite (padrão) | Esri World Imagery | `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}` | 18 | `"Esri"` |
| Ruas | OpenStreetMap | `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png` | 18 | `"© OpenStreetMap"` |

Outros pontos:

- Não há API key, token nem variável de ambiente de mapa no projeto. Uma busca por "mapbox" não encontra nada fora de `vendor/`.
- O navegador de cada usuário baixa os tiles (256 × 256 px) direto do provedor. Cada abertura do mapa e cada pan ou zoom gera novas requisições.
- A CSP em [index.html](../index.html) libera `img-src https:` de forma genérica, então trocar de provedor não exige mudar a CSP.
- O projeto não define `Referrer-Policy`, então o navegador usa o padrão (`strict-origin-when-cross-origin`) e envia a origem no Referer, como o OSM exige. A exceção é abrir o app via `file://`: aí não há Referer válido.

## 2. Esri World Imagery (camada Satélite)

### De onde vêm as imagens

É um mosaico global de imagens de satélite e aéreas, com resolução de 1 m ou melhor em muitas regiões. A Esri o monta com dados de **Vantor** (novo nome da Maxar), **Earthstar Geographics** e contribuições do **GIS User Community** (programa Community Maps). O serviço vai até o **nível 23** (escala ~1:71, ~2 cm/pixel). A cobertura em alta resolução varia por região e a data das imagens também.

### Termos de uso

- **Licença:** o item oficial do ArcGIS diz que a camada é licenciada pelo **Esri Master License Agreement** e aponta para os Termos de Uso da Esri.
- **Endpoint sem chave:** a página do serviço não informa cota nem limite. A documentação da Esri para desenvolvedores, porém, usa o host `ibasemaps-api.arcgis.com` **com token**, e as integrações de terceiros (AVEVA, leaflet-providers) dizem que é preciso ter conta ou API key e seguir os termos da Esri. Na prática, o uso sem chave é tolerado, mas não é o caminho oficial para aplicações. Ele pode ser limitado ou cortado a qualquer momento.
- **Uso offline / exportação:** a camada **não pode** ser usada para exportar tiles para uso offline. Para isso existe uma camada separada, a "World Imagery (for Export)".
- **Atribuição exigida:** `Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community`. O código mostra só `"Esri"`.

### Plano gratuito com API key (ArcGIS Location Platform)

| Modelo de cobrança | Grátis por mês | Acima disso |
| --- | --- | --- |
| Basemap tiles (por tile) | 2.000.000 tiles | US$ 0,15 / 1.000 tiles |
| Basemap sessions (por sessão) | 1.000 sessões | US$ 4,00 / 1.000 sessões |

Uma "sessão" é um período em que um usuário de um app usa um token de sessão para carregar tiles ilimitados. Para um app Leaflet simples, o modelo por tile costuma ser o mais direto.

### Zoom

O código limita a camada a `maxZoom: 18`, mas o serviço tem imagens até o nível 23 (o nível com imagem real depende do local). Em Belo Horizonte provavelmente dá para ir além de 18. Isso ajuda a localizar pontos com mais precisão, mas também aumenta o número de tiles por sessão.

## 3. OpenStreetMap (camada Ruas)

A [Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/) rege `tile.openstreetmap.org`. Os servidores são mantidos com doações e patrocínios, sem SLA.

**Limite de tráfego:** não há número publicado. A política descreve "uso pesado" de forma qualitativa: qualquer uso que prejudique o serviço para os outros.

**Exigências:**

- **URL:** usar só `https://tile.openstreetmap.org/{z}/{x}/{y}.png`. Os subdomínios `a.`, `b.` e `c.` podem ficar lentos ou ser retirados sem aviso. A URL deve ser configurável.
- **Atribuição:** visível no mapa (normalmente no canto inferior direito), seguindo as diretrizes da OSMF: `© OpenStreetMap contributors` com link para `https://www.openstreetmap.org/copyright`.
- **Referer:** apps web precisam enviar um Referer válido e não podem definir uma `Referrer-Policy` que o remova.
- **Cache:** respeitar os cabeçalhos de cache do servidor e não forçar `no-cache`.

**Proibido:**

- Download em massa, pré-carregamento de áreas, geração de pacotes (.mbtiles, .zip) e uso offline.
- User-Agent genérico ou falsificado (em apps nativos ou proxies).

**Bloqueio e uso comercial:** o acesso pode ser bloqueado sem aviso. A política diz que serviços comerciais, ou que pedem doações, devem estar "especialmente cientes" de que o acesso pode ser retirado a qualquer momento.

## 4. Mapbox (não usado hoje)

O projeto não usa Mapbox. Para referência, o free tier mensal atual é:

| Produto | Grátis por mês | Primeira faixa paga |
| --- | --- | --- |
| Mapbox GL JS (map loads) | 50.000 carregamentos | US$ 5,00 / 1.000 (até 100 mil) |
| Raster Tiles API | 750.000 requisições | US$ 0,25 / 1.000 (até 2 mi) |
| Static Tiles API | 200.000 requisições | US$ 0,50 / 1.000 (até 2 mi) |
| Vector Tiles API | 200.000 requisições | US$ 0,25 / 1.000 (até 2 mi) |
| Static Images API | 50.000 requisições | US$ 1,00 / 1.000 (até 500 mil) |

- **Com Mapbox GL JS**, cada map load inclui requisições ilimitadas de tiles vetoriais e raster. Só os carregamentos contam.
- **Com Leaflet** (o caso deste projeto), o consumo é medido por tile. Uma camada de satélite (`mapbox.satellite`) usaria a **Raster Tiles API** (750 mil grátis). Um estilo de ruas do Mapbox Studio usaria a **Static Tiles API** (200 mil grátis).
- Acima do free tier não há corte: a cobrança passa a ser pelas faixas pagas. É preciso ter conta e token.

## 5. Comparativo

Estimativa de consumo usada abaixo: uma sessão típica (abrir o mapa numa tela Full HD, dar alguns zooms e pans) baixa entre **150 e 300 tiles**. É uma estimativa, não uma medição deste app.

| Opção | Cota grátis/mês | Sessões grátis estimadas | Custo acima | Conta/chave | Adequado para |
| --- | --- | --- | --- | --- | --- |
| Esri sem chave (atual) | Não definida | — | — | Não | Protótipo, uso pessoal, baixo volume |
| Esri com API key | 2 mi tiles | ~6.700 – 13.000 | US$ 0,15 / 1.000 tiles | Sim | Produção, mesma imagem de hoje |
| OSM público (atual) | Não definida | — | — | Não | Baixo volume, não comercial |
| Mapbox Raster Tiles (satélite via Leaflet) | 750 mil tiles | ~2.500 – 5.000 | US$ 0,25 / 1.000 | Sim | Produção, se preferir a imagem da Mapbox |
| Mapbox GL JS | 50 mil map loads | 50.000 | US$ 5,00 / 1.000 loads | Sim | Exigiria trocar Leaflet por GL JS |

## 6. Problemas encontrados e recomendações

Em ordem de prioridade:

1. **Corrigir a atribuição do satélite** ([map.js:195](../map.js#L195)). Hoje: `"Esri"`. Exigido:

   ```js
   attribution:
     "Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community",
   ```

2. **Corrigir a atribuição e a URL do OSM** ([map.js:187-190](../map.js#L187-L190)):

   ```js
   const ruas = window.L.tileLayer(
     "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
     {
       maxZoom: 19,
       attribution:
         '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
     },
   );
   ```

3. **Decidir o uso pretendido.** Se o simulador for comercial, tiver muitos usuários ou depender do mapa para funcionar, o uso sem chave é um risco: pode ser bloqueado sem aviso e não há como medir o consumo.
4. **Satélite com API key da Esri** (se o item 3 se aplicar). Criar uma conta no ArcGIS Location Platform, gerar uma API key restrita ao domínio do app e usar o endpoint `ibasemaps-api.arcgis.com` com o token. O free tier de 2 milhões de tiles por mês deve bastar para alguns milhares de sessões. A imagem continua a mesma de hoje.
5. **Ruas com provedor próprio** (se o item 3 se aplicar). Trocar o OSM público por um provedor com plano (por exemplo MapTiler, Stadia Maps, Thunderforest ou a própria Esri, que tem basemaps de ruas no mesmo plano).
6. **Opcional: subir o `maxZoom` do satélite** para 19 ou mais, se a precisão de localização importar. Isso aumenta o consumo de tiles.

## Fontes

- [World_Imagery MapServer (descrição do serviço, créditos e níveis de zoom)](https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer)
- [Item World Imagery no ArcGIS (licença e restrição de exportação offline)](https://www.arcgis.com/sharing/rest/content/items/10df2279f9684e4a9f6a7f08febac2a9?f=json)
- [ArcGIS Location Platform — preços](https://location.arcgis.com/pricing/)
- [ArcGIS Blog — basemap sessions e modelo por tile](https://www.esri.com/arcgis-blog/products/platform/announcements/basemap-sessions)
- [AVEVA — exemplo de World_Imagery exigindo token](https://docs.aveva.com/bundle/gismapapp/page/1340015.html)
- [leaflet-providers — exigência de registro para mapas ArcGIS](https://github.com/rezalina/leaflet-providers)
- [OSMF Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/)
- [Mapbox — preços](https://www.mapbox.com/pricing)
- [Mapbox — visão geral de preços na documentação](https://docs.mapbox.com/accounts/overview/pricing/)
