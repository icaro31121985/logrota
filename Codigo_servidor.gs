/**
 * LogRota — versão Apps Script (sem servidor, sem cartão, sem chave de API)
 *
 * Publicar como App da Web:
 *   Executar como: "Usuário que acessa o app da Web"  -> a cota de mapas é de cada motorista
 *   Quem pode acessar: "Qualquer pessoa com Conta do Google"
 *
 * O PDF é lido no celular do motorista (Index.html). Para cá vem só a lista de endereços.
 */

var PARADAS_POR_CHAMADA = 23;   // paradas intermediárias por consulta de rota
var MAX_PARADAS = 150;          // endereços diferentes por romaneio
var VOLTAR_PARA_BASE = true;
var TIPOS_PRECISOS = ['street_address', 'premise', 'subpremise', 'establishment'];

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('LogRota')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
    .addMetaTag('mobile-web-app-capable', 'yes');
}

// ---------------------------------------------------------------- API do aplicativo (PWA)
// Implantação separada: App da Web, "Executar como: Eu", "Quem pode acessar: Qualquer pessoa".
// O app manda {chave, acao, ...} em texto JSON; a resposta é {ok, dados} ou {ok:false, erro}.
var CHAVE_APP = 'logrota-app-2026';  // a mesma que está no app (index.html)

function doPost(e) {
  var saida;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (req.chave !== CHAVE_APP) throw new Error('Acesso negado.');
    if (req.acao === 'rota') saida = { ok: true, dados: roteirizar(req.origem, req.grupos) };
    else if (req.acao === 'endereco') saida = { ok: true, dados: enderecoDaCoordenada(req.lat, req.lng) };
    else if (req.acao === 'pontos') saida = { ok: true, dados: pontosDeEnderecos(req.enderecos, req.cidade) };
    else if (req.acao === 'registrarRota') saida = { ok: true, dados: registrarRota(req.rota) };
    else if (req.acao === 'statusParadas') saida = { ok: true, dados: statusParadas(req.itens) };
    else if (req.acao === 'exportar') { conferirSenhaPainel_(req.senha); saida = { ok: true, dados: exportar(req.desde) }; }
    else if (req.acao === 'ping') saida = { ok: true, dados: 'ok' };
    else throw new Error('Ação desconhecida.');
  } catch (err) {
    saida = { ok: false, erro: (err && err.message) || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(saida)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Chamado pela página. grupos = [{endereco, itens:[...], entregas}]
 * Devolve {paradas, nao_localizados, avisos, total_entregas}.
 */
function roteirizar(origem, grupos) {
  // origem: {lat, lng} (GPS do celular) ou texto com o endereço da base
  if (!grupos || !grupos.length) throw new Error('Nenhum endereço encontrado no PDF.');
  if (grupos.length > MAX_PARADAS) {
    throw new Error('O romaneio tem ' + grupos.length + ' endereços; o limite é ' + MAX_PARADAS + '.');
  }
  var geocoder = Maps.newGeocoder().setRegion('br').setLanguage('pt-BR');

  var base, voltar = VOLTAR_PARA_BASE;
  if (origem && typeof origem === 'object' && isFinite(origem.lat) && isFinite(origem.lng)) {
    base = { lat: Number(origem.lat), lng: Number(origem.lng), cidade: cidadePorCoordenada_(origem.lat, origem.lng) };
    voltar = false;  // saindo da localização do entregador, a rota termina na última entrega
  } else {
    origem = String(origem || '').trim();
    if (!origem) throw new Error('Não recebi o ponto de partida. Permita a localização ou digite um endereço.');
    base = geocodificar_(geocoder, origem + ', Brasil');
    if (!base) throw new Error('Não localizei o ponto de partida. Confira o endereço digitado.');
  }
  var cidade = base.cidade || '';  // endereços sem cidade usam a cidade do ponto de partida

  var paradas = [], naoLocalizados = [], porCoordenada = {};
  grupos.forEach(function (g) {
    // Endereço já localizado no celular pelo banco do IBGE: não gasta a cota do Google
    var ponto = (isFinite(g.lat) && isFinite(g.lng) && g.lat !== null && g.lng !== null)
      ? { lat: Number(g.lat), lng: Number(g.lng), precisao_baixa: !!g.aprox, endereco_google: '' }
      : geocodificarConferido_(geocoder, g.endereco, cidade);
    if (!ponto) { naoLocalizados = naoLocalizados.concat(g.itens); return; }
    var chave = ponto.lat.toFixed(5) + ',' + ponto.lng.toFixed(5);
    if (!ponto.precisao_baixa && porCoordenada[chave]) {   // grafias diferentes do mesmo prédio
      var existente = porCoordenada[chave];
      existente.entregas += g.entregas;
      g.itens.forEach(function (i) { if (existente.itens.indexOf(i) < 0) existente.itens.push(i); });
      existente.codigos = existente.codigos.concat(g.codigos || []);
      if (nivel_(g) < nivel_(existente)) { existente.prioridade = g.prioridade; existente.prioridade_txt = g.prioridade_txt; }
      return;
    }
    var parada = { endereco: g.endereco, itens: g.itens.slice(), entregas: g.entregas, codigos: (g.codigos || []).slice(),
                   prioridade: nivel_(g), prioridade_txt: g.prioridade_txt || '',
                   lat: ponto.lat, lng: ponto.lng, precisao_baixa: ponto.precisao_baixa,
                   endereco_google: ponto.endereco_google || '', bairro_diferente: !!ponto.bairro_diferente };
    paradas.push(parada);
    if (!ponto.precisao_baixa) porCoordenada[chave] = parada;
  });

  if (!paradas.length) throw new Error('Nenhum endereço do romaneio foi localizado no mapa.');

  var avisos = [];
  var ordenadas = ordenarParadas_(base, paradas, avisos, voltar);
  var total = 0;
  ordenadas.forEach(function (p, i) { p.ordem = i + 1; total += p.entregas; });
  return { paradas: ordenadas, nao_localizados: naoLocalizados, avisos: avisos, total_entregas: total };
}

// ---------------------------------------------------------------- geocodificação

function semAcento_(texto) {
  return String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function textoParaGeocodificar_(endereco, cidade) {
  if (!cidade || /\b\d{5}-?\d{3}\b/.test(endereco)) return endereco + ', Brasil';
  if (semAcento_(endereco).indexOf(semAcento_(cidade)) >= 0) return endereco + ', Brasil';
  return endereco + ', ' + cidade + ', Brasil';
}

function geocodificar_(geocoder, texto) {
  var cache = CacheService.getScriptCache();
  var chave = 'g3:' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, semAcento_(texto), Utilities.Charset.UTF_8));
  var salvo = cache.get(chave);
  if (salvo) return JSON.parse(salvo);
  // Cache permanente: endereço já buscado em outro dia não gasta a cota de mapas de novo
  var props = PropertiesService.getScriptProperties();
  // Regras do Google Maps: coordenadas dele só podem ficar guardadas por até 30 dias
  var guardado = props.getProperty(chave);
  if (guardado) {
    var g = JSON.parse(guardado);
    if (g && g.t && Date.now() - g.t < 30 * 864e5) { cache.put(chave, guardado, 21600); return g; }
    props.deleteProperty(chave);
  }

  var resposta;
  for (var tentativa = 0; ; tentativa++) {  // o Maps às vezes pede uma pausa entre chamadas
    try { resposta = geocoder.geocode(texto); break; }
    catch (e) {
      if (tentativa >= 2) throw new Error(mensagemDeLimite_(e));
      Utilities.sleep(1500 * (tentativa + 1));
    }
  }
  if (resposta.status === 'OVER_QUERY_LIMIT') {
    throw new Error('Sua conta Google atingiu o limite diário de mapas. Tente de novo amanhã.');
  }
  var ponto = null;
  if (resposta.status === 'OK' && resposta.results && resposta.results.length) {
    var r = resposta.results[0];
    var tipos = r.types || [];
    // Só achou a cidade/estado (sem a rua): melhor tratar como "não localizado" do que mandar para o centro
    var soCidade = ['locality', 'administrative_area_level_1', 'administrative_area_level_2', 'country'].some(function (t) { return tipos.indexOf(t) >= 0; });
    if (soCidade) { cache.put(chave, 'null', 600); return null; }
    var preciso = tipos.some(function (t) { return TIPOS_PRECISOS.indexOf(t) >= 0; });
    ponto = {
      cidade: cidadeDe_(r),
      bairro: bairroDe_(r),
      lat: r.geometry.location.lat,
      lng: r.geometry.location.lng,
      precisao_baixa: !!r.partial_match || r.geometry.location_type === 'APPROXIMATE' || !preciso,
      // endereço já corrigido pelo Google: é o que vai para o Maps (o texto do romaneio pode ter erro de leitura)
      endereco_google: (r.formatted_address || '').replace(/, (Brazil|Brasil)$/, '')
    };
  }
  cache.put(chave, JSON.stringify(ponto), ponto ? 21600 : 600);
  if (ponto) { ponto.t = Date.now(); try { props.setProperty(chave, JSON.stringify(ponto)); } catch (e) { /* espaço cheio: segue sem guardar */ } }
  return ponto;
}

function bairroDe_(resultado) {
  var bairro = '';
  (resultado.address_components || []).forEach(function (c) {
    var t = c.types || [];
    if (!bairro && (t.indexOf('sublocality_level_1') >= 0 || t.indexOf('sublocality') >= 0 || t.indexOf('neighborhood') >= 0)) bairro = c.long_name;
  });
  return bairro;
}

// Bairro escrito no romaneio: "Rua X - 252, Tristeza, Porto Alegre" -> "Tristeza"
function bairroDoRomaneio_(endereco) {
  var partes = String(endereco).split(',').map(function (s) { return s.trim(); });
  return partes.length >= 3 ? partes[partes.length - 2] : '';
}

// O bairro que o Google achou aparece no endereço do romaneio? (aceita abreviação, ex.: "Cam" = Camaquã)
function mesmoBairro_(endereco, ponto) {
  if (!bairroDoRomaneio_(endereco) || !ponto.bairro) return true;  // sem como conferir
  var texto = semAcento_(endereco).replace(/[^a-z0-9]+/g, ' ');
  var palavras = texto.split(' ').filter(function (w) { return w.length >= 3; });
  var doGoogle = semAcento_(ponto.bairro).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(function (w) { return w.length >= 4; });
  if (!doGoogle.length) return true;
  var achadas = doGoogle.filter(function (w) {
    return (' ' + texto + ' ').indexOf(' ' + w + ' ') >= 0 ||
      palavras.some(function (p) { return w.indexOf(p) === 0; });
  }).length;
  return achadas * 2 >= doGoogle.length;
}

// Geocodifica e confere se o Google achou o endereço no mesmo bairro do romaneio.
// O OCR às vezes troca "I" maiúsculo por "l" (ex.: "Rua lete" no lugar de "Rua Iete"): tenta corrigir.
function geocodificarConferido_(geocoder, endereco, cidade) {
  var ponto = geocodificar_(geocoder, textoParaGeocodificar_(endereco, cidade));
  if (!ponto || mesmoBairro_(endereco, ponto)) return ponto;
  var corrigido = endereco.replace(/(^|\s)l(?=[aeiouáéíóú])/g, '$1I');
  if (corrigido !== endereco) {
    var outro = geocodificar_(geocoder, textoParaGeocodificar_(corrigido, cidade));
    if (outro && mesmoBairro_(endereco, outro)) return outro;
  }
  var copia = JSON.parse(JSON.stringify(ponto));
  copia.precisao_baixa = true;
  copia.bairro_diferente = true;
  return copia;
}

function cidadeDe_(resultado) {
  var cidade = '';
  (resultado.address_components || []).forEach(function (c) {
    if (!cidade && (c.types || []).indexOf('administrative_area_level_2') >= 0) cidade = c.long_name;
  });
  (resultado.address_components || []).forEach(function (c) {
    if ((c.types || []).indexOf('locality') >= 0) cidade = c.long_name;
  });
  return cidade;
}

// Chamado pela página ao abrir: endereço aproximado de onde o entregador está
function enderecoDaCoordenada(lat, lng) {
  var r = Maps.newGeocoder().setLanguage('pt-BR').reverseGeocode(Number(lat), Number(lng));
  if (r.status !== 'OK' || !r.results.length) return '';
  return r.results[0].formatted_address.replace(/, Brazil$|, Brasil$/, '').replace(/, \d{5}-\d{3}/, '');
}

function cidadePorCoordenada_(lat, lng) {
  try {
    var r = Maps.newGeocoder().setLanguage('pt-BR').reverseGeocode(Number(lat), Number(lng));
    return r.status === 'OK' && r.results.length ? cidadeDe_(r.results[0]) : '';
  } catch (e) {
    return '';
  }
}

function mensagemDeLimite_(e) {
  var msg = String(e && e.message || e);
  if (/short time|per second/i.test(msg)) return 'O Google Maps pediu uma pausa. Tente de novo em instantes.';
  if (/too many times|limit|quota|muitas vezes|mesmo dia|limite|cota/i.test(msg)) {
    return 'O limite diário gratuito do Google Maps acabou (é compartilhado por todos os motoristas). Ele renova em até 24 horas. Rotas de endereços já usados antes continuam funcionando.';
  }
  return 'O Google Maps não respondeu. Tente de novo. (' + msg + ')';
}

// ---------------------------------------------------------------- ordenação

function distanciaKm_(a, b) {
  var rad = Math.PI / 180;
  var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  var h = Math.pow(Math.sin(dLat / 2), 2) +
          Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.pow(Math.sin(dLng / 2), 2);
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function vizinhoMaisProximo_(base, pontos) {
  var restantes = pontos.slice(), ordem = [], atual = base;
  while (restantes.length) {
    var melhor = 0, menor = Infinity;
    for (var i = 0; i < restantes.length; i++) {
      var d = distanciaKm_(atual, restantes[i]);
      if (d < menor) { menor = d; melhor = i; }
    }
    atual = restantes.splice(melhor, 1)[0];
    ordem.push(atual);
  }
  return ordem;
}

function otimizarBloco_(origem, destino, bloco) {
  var identidade = bloco.map(function (_, i) { return i; });
  if (bloco.length < 2) return identidade;
  var finder = Maps.newDirectionFinder()
    .setOrigin(origem.lat, origem.lng)
    .setDestination(destino.lat, destino.lng)
    .setMode(Maps.DirectionFinder.Mode.DRIVING)
    .setOptimizeWaypoints(true)
    .setLanguage('pt-BR');
  bloco.forEach(function (p) { finder.addWaypoint(p.lat, p.lng); });
  var resposta;
  try {
    resposta = finder.getDirections();
  } catch (e) {
    throw new Error(mensagemDeLimite_(e));
  }
  if (resposta.status !== 'OK' || !resposta.routes || !resposta.routes.length) {
    throw new Error('Rota não encontrada (' + resposta.status + ')');
  }
  var ordem = resposta.routes[0].waypoint_order || [];
  var conferida = ordem.slice().sort(function (a, b) { return a - b; });
  for (var i = 0; i < bloco.length; i++) if (conferida[i] !== i) return identidade;
  return ordem;
}

// Tenta de novo, com uma pausa, quando o Maps recusa a chamada
function tentarOtimizar_(origem, destino, bloco) {
  for (var tentativa = 0; ; tentativa++) {
    try { return otimizarBloco_(origem, destino, bloco); }
    catch (e) {
      if (tentativa >= 2 || /limite diário/.test(e.message)) throw e;
      Utilities.sleep(1500 * (tentativa + 1));
    }
  }
}

// Prioridade: número menor vai antes (1 = mais urgente; 50 = sem prioridade; 60 = baixa)
function nivel_(g) {
  var n = Number(g && g.prioridade);
  return isFinite(n) && n > 0 ? n : 50;
}

// Ordena por nível de prioridade: primeiro todas as do nível 1, depois 2, ... e por fim as sem prioridade.
// Cada nível é otimizado à parte e começa de onde o nível anterior terminou.
function ordenarParadas_(base, paradas, avisos, voltar) {
  var niveis = {};
  paradas.forEach(function (p) { var n = nivel_(p); (niveis[n] = niveis[n] || []).push(p); });
  var chaves = Object.keys(niveis).map(Number).sort(function (a, b) { return a - b; });
  var resultado = [], atual = base;
  chaves.forEach(function (n, k) {
    var ultimo = k === chaves.length - 1;
    var parte = ordenarGrupo_(atual, niveis[n], avisos, ultimo && voltar ? base : null);
    resultado = resultado.concat(parte);
    atual = parte[parte.length - 1];
  });
  return resultado;
}

// ---------------------------------------------------------------- ordem das paradas
// 1) Começa pelos aglomerados (onde há mais pacotes juntos) e ajusta a rota inteira
//    para entregar o máximo de pacotes cedo, sem rodar a mais.
// 2) O Google Maps acerta a ordem fina pelas ruas, em trechos sobrepostos.
var PESO_PACOTES = 1;          // 0 = só menos km; maior = prioriza entregar mais pacotes cedo
var RAIO_AGLOMERADO_KM = 0.4;  // pacotes a até 400 m contam como "juntos"
var TEMPO_MAX_BUSCA_MS = 9000;

function kmRua_(a, b) { return distanciaKm_(a, b) * 1.3; }

function custoRota_(base, ordem, fim) {
  var km = 0, soma = 0, pac = 0, ant = base;
  for (var i = 0; i < ordem.length; i++) {
    km += kmRua_(ant, ordem[i]);
    var n = ordem[i].entregas || 1; soma += n * km; pac += n; ant = ordem[i];
  }
  if (fim) km += kmRua_(ant, fim);
  return km + (pac ? PESO_PACOTES * soma / pac : 0);
}

function gulosoAglomerados_(base, pontos) {
  var rest = pontos.slice(), ordem = [], atual = base;
  while (rest.length) {
    var mi = 0, ms = -Infinity;
    for (var i = 0; i < rest.length; i++) {
      var viz = 0;
      for (var j = 0; j < rest.length; j++) if (distanciaKm_(rest[i], rest[j]) <= RAIO_AGLOMERADO_KM) viz += (rest[j].entregas || 1);
      var nota = viz / (kmRua_(atual, rest[i]) + 0.3);
      if (nota > ms) { ms = nota; mi = i; }
    }
    atual = rest.splice(mi, 1)[0];
    ordem.push(atual);
  }
  return ordem;
}

// Busca local na rota inteira: inverte trechos (2-opt) e muda paradas de lugar (or-opt)
function melhorarRota_(base, ordem, fim, prazo) {
  var melhor = ordem.slice(), cm = custoRota_(base, melhor, fim), n = melhor.length, mudou = true;
  while (mudou && Date.now() < prazo) {
    mudou = false;
    for (var i = 0; i < n - 1 && Date.now() < prazo; i++) {
      for (var j = i + 1; j < n; j++) {
        var c = melhor.slice(0, i).concat(melhor.slice(i, j + 1).reverse(), melhor.slice(j + 1));
        var cc = custoRota_(base, c, fim);
        if (cc < cm - 1e-9) { melhor = c; cm = cc; mudou = true; }
      }
    }
    for (var len = 1; len <= 3 && Date.now() < prazo; len++) {
      for (var a = 0; a + len <= n; a++) {
        var seg = melhor.slice(a, a + len), resto = melhor.slice(0, a).concat(melhor.slice(a + len));
        for (var k = 0; k <= resto.length; k++) {
          if (k === a) continue;
          var c2 = resto.slice(0, k).concat(seg, resto.slice(k)), cc2 = custoRota_(base, c2, fim);
          if (cc2 < cm - 1e-9) {
            melhor = c2; cm = cc2; mudou = true;
            seg = melhor.slice(a, a + len); resto = melhor.slice(0, a).concat(melhor.slice(a + len));
          }
        }
      }
    }
  }
  return melhor;
}

function ordenarGrupo_(base, paradas, avisos, destinoFinal) {
  if (paradas.length < 2) return paradas.slice();
  var prazo = Date.now() + TEMPO_MAX_BUSCA_MS;
  var a = melhorarRota_(base, gulosoAglomerados_(base, paradas), destinoFinal, prazo);
  var b = melhorarRota_(base, vizinhoMaisProximo_(base, paradas), destinoFinal, Date.now() + 2500);
  var ordem = custoRota_(base, b, destinoFinal) < custoRota_(base, a, destinoFinal) ? b : a;

  // Ajuste fino pelas ruas: o Google reordena trechos de até 23 paradas com início e fim fixos.
  // Duas passadas deslocadas para corrigir também as emendas entre os trechos.
  var falhou = false;
  [0, Math.floor(PARADAS_POR_CHAMADA / 2)].forEach(function (desloc) {
    if (falhou || ordem.length < 3) return;
    for (var ini = desloc; ini < ordem.length; ini += PARADAS_POR_CHAMADA) {
      var fimIdx = Math.min(ini + PARADAS_POR_CHAMADA, ordem.length);
      var bloco = ordem.slice(ini, fimIdx);
      var ultimoBloco = fimIdx >= ordem.length;
      var origem = ini === 0 ? base : ordem[ini - 1];
      var destino;
      if (!ultimoBloco) destino = ordem[fimIdx];
      else if (destinoFinal) destino = destinoFinal;
      else { destino = bloco[bloco.length - 1]; bloco = bloco.slice(0, -1); }
      if (bloco.length < 2) continue;
      try {
        var idx = tentarOtimizar_(origem, destino, bloco);
        var novo = idx.map(function (k) { return bloco[k]; });
        for (var t = 0; t < novo.length; t++) ordem[ini + t] = novo[t];
      } catch (e) {
        console.log('Ajuste pelo Google falhou: ' + e.message);
        if (/limite diário/.test(e.message)) throw e;
        falhou = true;
        var aviso = 'Parte da rota foi ordenada só por proximidade (o Google Maps não respondeu).';
        if (avisos.indexOf(aviso) < 0) avisos.push(aviso);
        return;
      }
    }
  });
  return ordem;
}

/**
 * Página "Pacotes fora de rota": só acha as coordenadas (não calcula rota).
 * Recebe até 200 endereços; devolve {lat, lng, endereco_google, precisao_baixa} ou null para cada um.
 */
function pontosDeEnderecos(enderecos, cidade) {
  if (!enderecos || !enderecos.length) return [];
  if (enderecos.length > 200) throw new Error('Mande no máximo 200 endereços por vez.');
  var geocoder = Maps.newGeocoder().setRegion('br').setLanguage('pt-BR');
  return enderecos.map(function (e) {
    var p = geocodificarConferido_(geocoder, String(e || ''), cidade || '');
    return p ? { lat: p.lat, lng: p.lng, endereco_google: p.endereco_google || '', precisao_baixa: !!p.precisao_baixa } : null;
  });
}

// ======================================================================= PAINEL DA BASE
// As rotas montadas pelos motoristas ficam numa planilha Google da conta do LogRota.
// Aba "Rotas": uma linha por rota. Aba "Paradas": uma linha por parada, com o status atualizado.
// A senha do painel fica nas propriedades do script (nunca no código, que é público no GitHub).
var COLS_ROTAS = ['id_rota', 'data', 'motorista', 'rota', 'veiculo', 'inicio_lat', 'inicio_lng', 'paradas', 'pacotes', 'km_estimado', 'fora_area', 'criado_em'];
var COLS_PARADAS = ['chave', 'id_rota', 'data', 'motorista', 'rota', 'ordem', 'endereco', 'bairro', 'lat', 'lng', 'pacotes', 'codigos',
                    'fora_area', 'fora_km', 'status', 'entregues', 'nao_entregues', 'atualizado_em', 'entrega_lat', 'entrega_lng'];

function planilha_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('PLANILHA_ID'), ss = null;
  if (id) { try { ss = SpreadsheetApp.openById(id); } catch (e) { ss = null; } }
  if (!ss) {
    ss = SpreadsheetApp.create('LogRota - Rotas dos motoristas');
    var r = ss.getSheets()[0]; r.setName('Rotas'); r.appendRow(COLS_ROTAS); r.setFrozenRows(1);
    var p = ss.insertSheet('Paradas'); p.appendRow(COLS_PARADAS); p.setFrozenRows(1);
    props.setProperty('PLANILHA_ID', ss.getId());
    criarAbasDeAnalise_(ss);
  }
  var abaP = ss.getSheetByName('Paradas');
  if (abaP.getLastColumn() < COLS_PARADAS.length) abaP.getRange(1, 1, 1, COLS_PARADAS.length).setValues([COLS_PARADAS]);
  return ss;
}

function conferirSenhaPainel_(senha) {
  var certa = PropertiesService.getScriptProperties().getProperty('SENHA_PAINEL');
  if (!certa || String(senha || '') !== certa) throw new Error('Senha do painel incorreta.');
}

// Datas e ids vão como texto (com ') para a planilha não converter "2026-12-16"; números ficam números
function escrever_(aba, linha, col, valores) {
  aba.getRange(linha, col, valores.length, valores[0].length).setValues(valores.map(function (l) {
    return l.map(function (v) { return (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) ? "'" + v : v; });
  }));
}
function agora_() { return Utilities.formatDate(new Date(), 'America/Sao_Paulo', "yyyy-MM-dd HH:mm:ss"); }
function texto_(v, max) { return String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').slice(0, max || 200); }
function num_(v) { var n = Number(v); return isFinite(n) ? n : ''; }

// O app manda a rota assim que ela é montada. Se a mesma rota (mesmo dia + motorista + código da rota)
// já estiver na planilha — o motorista subiu o romaneio de novo —, junta em vez de somar:
// pacote que já estava mantém o status (entregue, não entregue, hora, ponto); só entra o que é novo;
// pacote antigo que não veio no romaneio novo continua no fim da lista. Nada fica duplicado.
function normal_(t) { return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }

function registrarRota(r) {
  if (!r || !r.id || !r.paradas || !r.paradas.length) throw new Error('Rota vazia.');
  if (r.paradas.length > 400) throw new Error('Rota grande demais.');
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    var ss = planilha_(), abaR = ss.getSheetByName('Rotas'), abaP = ss.getSheetByName('Paradas');
    var id = texto_(r.id, 80), data = texto_(r.data, 10);
    var mesma = function (d, m, ro) { return String(d) === data && normal_(m) === normal_(r.motorista) && normal_(ro) === normal_(r.rota); };

    // Paradas antigas desta rota (qualquer id anterior do mesmo dia/motorista/rota)
    var nP = abaP.getLastRow(), velhas = [], linhasVelhas = [];
    if (nP >= 2) {
      abaP.getRange(2, 1, nP - 1, COLS_PARADAS.length).getValues().forEach(function (v, k) {
        if (v[1] === id || mesma(v[2], v[3], v[4])) { velhas.push(v); linhasVelhas.push(k + 2); }
      });
    }
    var porCodigo = {}, porEndereco = {};
    velhas.forEach(function (v, k) {
      String(v[11] || '').split(/\s+/).filter(Boolean).forEach(function (c) { porCodigo[c] = k; });
      porEndereco[normal_(v[6])] = k;
    });
    var usadas = {};

    var pacotes = 0, fora = 0, linhas = [];
    r.paradas.forEach(function (p, i) {
      var n = Number(p.pacotes) || 1, cods = (p.codigos || []).map(String);
      var k = -1;
      cods.some(function (c) { if (c in porCodigo && !usadas[porCodigo[c]]) { k = porCodigo[c]; return true; } return false; });
      if (k < 0 && (normal_(p.endereco) in porEndereco) && !usadas[porEndereco[normal_(p.endereco)]]) k = porEndereco[normal_(p.endereco)];
      var st = ['pendente', 0, 0, agora_(), '', ''];
      if (k >= 0) {
        usadas[k] = true;
        var v = velhas[k];
        st = [v[14] || 'pendente', Number(v[15]) || 0, Number(v[16]) || 0, v[17] || agora_(), v[18], v[19]];
        if (st[0] === 'entregue' && n > (Number(v[10]) || 1)) st[0] = 'parcial';   // chegou pacote novo no mesmo endereço
      }
      pacotes += n; if (p.fora_area) fora++;
      linhas.push([id + '|' + (i + 1), id, data, texto_(r.motorista, 60), texto_(r.rota, 30), i + 1, texto_(p.endereco, 200),
                   texto_(p.bairro, 80), num_(p.lat), num_(p.lng), n, texto_(cods.join(' '), 300),
                   p.fora_area ? 'sim' : '', p.fora_area ? num_(Math.round(p.fora_km * 10) / 10) : ''].concat(st));
    });
    // Antigas que não vieram no romaneio novo: ficam no fim (não se perde o que já foi feito)
    velhas.forEach(function (v, k) {
      if (usadas[k]) return;
      var ord = linhas.length + 1, n = Number(v[10]) || 1;
      pacotes += n; if (v[12]) fora++;
      linhas.push([id + '|' + ord, id, data, texto_(r.motorista, 60), texto_(r.rota, 30), ord].concat(v.slice(6)));
    });

    apagarLinhas_(abaP, linhasVelhas);
    var linhasRotas = [], nR = abaR.getLastRow();
    if (nR >= 2) abaR.getRange(2, 1, nR - 1, 4).getValues().forEach(function (v, k) {
      if (v[0] === id || mesma(v[1], v[2], v[3])) linhasRotas.push(k + 2);
    });
    apagarLinhas_(abaR, linhasRotas);

    escrever_(abaP, abaP.getLastRow() + 1, 1, linhas);
    escrever_(abaR, abaR.getLastRow() + 1, 1, [[id, data, texto_(r.motorista, 60), texto_(r.rota, 30), texto_(r.veiculo, 10),
                    num_(r.inicio && r.inicio.lat), num_(r.inicio && r.inicio.lng), linhas.length, pacotes,
                    num_(Math.round((Number(r.km) || 0) * 10) / 10), fora, agora_()]]);
    return { id: id, paradas: linhas.length, ja_existiam: Object.keys(usadas).length, novas: r.paradas.length - Object.keys(usadas).length };
  } finally { lock.releaseLock(); }
}

// Apaga linhas (números de linha da planilha) em blocos seguidos, de baixo para cima
function apagarLinhas_(aba, linhas) {
  linhas = linhas.slice().sort(function (a, b) { return b - a; });
  var i = 0;
  while (i < linhas.length) {
    var fim = linhas[i], ini = fim;
    while (i + 1 < linhas.length && linhas[i + 1] === ini - 1) { i++; ini--; }
    aba.deleteRows(ini, fim - ini + 1);
    i++;
  }
}

function apagarRota_(abaR, abaP, id) {
  [abaP, abaR].forEach(function (aba) {
    var col = aba === abaP ? 2 : 1, n = aba.getLastRow(), linhas = [];
    if (n < 2) return;
    aba.getRange(2, col, n - 1, 1).getValues().forEach(function (v, k) { if (v[0] === id) linhas.push(k + 2); });
    apagarLinhas_(aba, linhas);
  });
}

// Status das paradas: [{id, ordem, status, entregues, nao_entregues}]. O app junta vários de uma vez.
function statusParadas(itens) {
  if (!itens || !itens.length) return 0;
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var aba = planilha_().getSheetByName('Paradas'), n = aba.getLastRow(), feitos = 0;
    if (n < 2) return 0;
    var chaves = aba.getRange(2, 1, n - 1, 1).getValues().map(function (v) { return v[0]; });
    var colStatus = COLS_PARADAS.indexOf('status') + 1;
    itens.slice(0, 500).forEach(function (it) {
      var k = chaves.lastIndexOf(texto_(it.id, 80) + '|' + Number(it.ordem));
      if (k < 0) return;
      var st = ['pendente', 'entregue', 'nao_entregue', 'parcial'].indexOf(it.status) >= 0 ? it.status : 'pendente';
      var ponto = isFinite(it.lat) && isFinite(it.lng) && it.lat !== null ? [Number(it.lat), Number(it.lng)] : ['', ''];
      escrever_(aba, k + 2, colStatus, [[st, Number(it.entregues) || 0, Number(it.nao_entregues) || 0, agora_()].concat(ponto)]);
      feitos++;
    });
    return feitos;
  } finally { lock.releaseLock(); }
}

function linhasComoObjetos_(aba, filtro) {
  var n = aba.getLastRow(); if (n < 2) return [];
  var v = aba.getRange(1, 1, n, aba.getLastColumn()).getDisplayValues(), cab = v[0], out = [];
  for (var i = 1; i < v.length; i++) {
    var o = {}; for (var c = 0; c < cab.length; c++) o[cab[c]] = v[i][c];
    if (!filtro || filtro(o)) out.push(o);
  }
  return out;
}

// Painel: rotas e paradas de um dia (yyyy-mm-dd)
function dadosDoPainel(data) {
  data = texto_(data || Utilities.formatDate(new Date(), 'America/Sao_Paulo', 'yyyy-MM-dd'), 10);
  var ss = planilha_();
  return {
    data: data,
    rotas: linhasComoObjetos_(ss.getSheetByName('Rotas'), function (o) { return o.data === data; }),
    paradas: linhasComoObjetos_(ss.getSheetByName('Paradas'), function (o) { return o.data === data; })
  };
}

// Cópia para o MySQL: tudo desde uma data
function exportar(desde) {
  desde = texto_(desde || '2000-01-01', 10);
  var ss = planilha_();
  return {
    rotas: linhasComoObjetos_(ss.getSheetByName('Rotas'), function (o) { return o.data >= desde; }),
    paradas: linhasComoObjetos_(ss.getSheetByName('Paradas'), function (o) { return o.data >= desde; })
  };
}

// Rodar UMA vez no editor (Executar > configurarPainel): cria a planilha e grava a senha da cópia para o MySQL.
// Depois de rodar, apague a senha daqui e salve (ela fica só nas propriedades do script).
function configurarPainel() {
  var senha = '';
  if (senha) PropertiesService.getScriptProperties().setProperty('SENHA_PAINEL', senha);
  var ss = planilha_();
  criarAbasDeAnalise_(ss);
  Logger.log('Planilha: ' + ss.getUrl());
  Logger.log('Senha configurada: ' + (PropertiesService.getScriptProperties().getProperty('SENHA_PAINEL') ? 'sim' : 'NAO'));
}

// Abas de análise (fórmulas): resumo por rota e regiões rodadas com % da rota
function criarAbasDeAnalise_(ss) {
  // Colunas de Paradas: B id_rota, C data, D motorista, E rota, H bairro, K pacotes, M fora_area, O status, P entregues, Q nao_entregues
  var res = ss.getSheetByName('Resumo por rota') || ss.insertSheet('Resumo por rota', 0);
  res.clear();
  res.getRange('A1').setFormula('=QUERY(Paradas!B:Q;"select C, D, E, count(F), sum(K), sum(P), sum(Q) where B is not null group by C, D, E order by C desc, D ' +
    'label C \'Data\', D \'Motorista\', E \'Rota\', count(F) \'Paradas\', sum(K) \'Pacotes\', sum(P) \'Entregues\', sum(Q) \'Não entregues\'";1)');
  res.getRange('H1:K1').setValues([['Pendentes', '% entregue', 'Fora da área', 'Km estimado']]);
  res.getRange('H2').setFormula('=ARRAYFORMULA(IF(A2:A="";;E2:E-F2:F-G2:G))');
  res.getRange('I2').setFormula('=ARRAYFORMULA(IF(A2:A="";;IFERROR(F2:F/E2:E;0)))');
  res.getRange('J2').setFormula('=ARRAYFORMULA(IF(A2:A="";;COUNTIFS(Paradas!C:C;A2:A;Paradas!D:D;B2:B;Paradas!M:M;"sim")))');
  res.getRange('K2').setFormula('=ARRAYFORMULA(IF(A2:A="";;SUMIFS(Rotas!J:J;Rotas!B:B;A2:A;Rotas!C:C;B2:B)))');
  res.getRange('L1:N1').setValues([['Região principal', 'Cidade', '% da rota na região']]);
  // Região principal = bairro com mais pacotes da rota (a aba Regiões rodadas já vem ordenada assim)
  var chaveReg = "'Regiões rodadas'!A2:A&\"|\"&'Regiões rodadas'!B2:B&\"|\"&'Regiões rodadas'!C2:C";
  var topo = 'XLOOKUP(A2:A&"|"&B2:B&"|"&C2:C;' + chaveReg + ';';
  res.getRange('L2').setFormula('=ARRAYFORMULA(IF(A2:A="";;IFERROR(REGEXEXTRACT(' + topo + '\'Regiões rodadas\'!D2:D;"");"^(.*) - [^-]+$");"")))');
  res.getRange('M2').setFormula('=ARRAYFORMULA(IF(A2:A="";;IFERROR(REGEXEXTRACT(' + topo + '\'Regiões rodadas\'!D2:D;"");"- ([^-]+)$");"")))');
  res.getRange('N2').setFormula('=ARRAYFORMULA(IF(A2:A="";;IFERROR(TO_PERCENT(ROUND(' + topo + '\'Regiões rodadas\'!F2:F;"");2));"")))');
  res.getRange('I2:I').setNumberFormat('0%');
  res.getRange('A1:N1').setFontWeight('bold'); res.setFrozenRows(1);

  var reg = ss.getSheetByName('Regiões rodadas') || ss.insertSheet('Regiões rodadas', 1);
  reg.clear();
  reg.getRange('A1').setFormula('=QUERY(Paradas!B:K;"select C, D, E, H, sum(K) where B is not null group by C, D, E, H order by C desc, D, sum(K) desc ' +
    'label C \'Data\', D \'Motorista\', E \'Rota\', H \'Bairro - cidade\', sum(K) \'Pacotes\'";1)');
  reg.getRange('F1').setValue('% da rota');
  reg.getRange('F2').setFormula('=ARRAYFORMULA(IF(A2:A="";;IFERROR(E2:E/SUMIFS(Paradas!K:K;Paradas!C:C;A2:A;Paradas!D:D;B2:B);0)))');
  reg.getRange('F2:F').setNumberFormat('0%');
  reg.getRange('A1:F1').setFontWeight('bold'); reg.setFrozenRows(1);
}
