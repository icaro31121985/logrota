/* LogRota — banco de endereços do IBGE (CNEFE, Censo 2022) consultado no próprio celular.
 * Um arquivo SQLite por região em dados/<regiao>.db.gz. Baixa uma vez e guarda no aparelho.
 * Se a região não tiver banco ou o endereço não estiver nele, o app usa o Google como antes. */
(function () {
  var REGIOES = [
    { id: 'porto_alegre', nome: 'Porto Alegre', centro: [-30.05, -51.19], raio: 25, cidades: ['porto alegre'], partes: 2 },
    { id: 'campinas', nome: 'Campinas', centro: [-22.88, -47.07], raio: 25, cidades: ['campinas'], partes: 2 },
    { id: 'bauru', nome: 'Bauru', centro: [-22.32, -49.06], raio: 20, cidades: ['bauru'], partes: 1 }
  ];
  var VERSAO = '2022-1';
  var SQLJS = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.8.0/';
  var BASE = (function () {
    var s = document.currentScript && document.currentScript.src;
    return s ? s.replace(/[^\/]*$/, '') : '';
  })();

  var TIPOS = {}, ABREV = {}, PART = {};
  'rua r avenida av travessa tv trav alameda al estrada estr est rodovia rod praca pca largo lgo viela passagem beco acesso via servidao caminho vila ladeira parque jardim'.split(' ').forEach(function (t) { TIPOS[t] = 1; });
  ('dr:doutor prof:professor profa:professora gen:general cel:coronel mal:marechal pres:presidente sen:senador dep:deputado ' +
   'des:desembargador eng:engenheiro cap:capitao ten:tenente sto:santo sta:santa n:nossa sra:senhora pe:padre vig:vigario ' +
   'cons:conselheiro gov:governador brig:brigadeiro alm:almirante maj:major ver:vereador dq:duque vis:visconde bar:barao ' +
   'cmte:comandante com:comendador d:dom').split(' ').forEach(function (p) { var a = p.split(':'); ABREV[a[0]] = a[1]; });
  'de da do das dos e'.split(' ').forEach(function (t) { PART[t] = 1; });

  function semAcento(t) { return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x00-\x7f]/g, '').toLowerCase(); }
  function nomeRua(t) {
    var p = semAcento(t).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
    // "Vila Assuncao Rua Caiapo": o logradouro começa no último "rua/avenida/..." do texto
    for (var k = p.length - 2; k > 0; k--) if (/^(rua|avenida|av|travessa|alameda|estrada|rodovia)$/.test(p[k])) { p = p.slice(k); break; }
    while (p.length && TIPOS[p[0]]) p.shift();
    return p.map(function (w) { return ABREV[w] || w; }).filter(function (w) { return !PART[w]; }).join(' ');
  }
  // 'Rua X, 601 - Bairro' / 'RUA X - 601, BAIRRO, Cidade' -> {nome, numero, bairro}
  function partes(e) {
    e = String(e || '');
    var m = /^(.*?)[,\-]\s*(\d{1,6})\b(.*)$/.exec(e);
    // Sem vírgula: "Rua Hermantino Coelho 595 Ap 31-B ..." (número depois de 2+ palavras); fica com o que vier primeiro
    var m2 = /^((?:\S+\s+){2,}?)(\d{1,6})\b(.*)$/.exec(e);
    if (m2 && (!m || m2[1].trim().length < m[1].length)) m = [m2[0], m2[1].trim(), m2[2], m2[3]];
    if (!m) return { nome: nomeRua(e), numero: 0, bairro: '' };
    var resto = m[3].replace(/^[\s,\-]+/, '');
    return { nome: nomeRua(m[1]), numero: +m[2], bairro: resto ? semAcento(resto.split(/[,\-]/)[0].trim()) : '' };
  }
  function parecido(a, b) {  // 0..1 (Levenshtein)
    if (a === b) return 1;
    var m = a.length, n = b.length, d = [], i, j;
    for (i = 0; i <= m; i++) d[i] = [i];
    for (j = 0; j <= n; j++) d[0][j] = j;
    for (i = 1; i <= m; i++) for (j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return 1 - d[m][n] / Math.max(m, n, 1);
  }
  function km(a, b) {
    var r = Math.PI / 180, h = Math.pow(Math.sin((b[0] - a[0]) * r / 2), 2) + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.pow(Math.sin((b[1] - a[1]) * r / 2), 2);
    return 6371 * 2 * Math.asin(Math.sqrt(h));
  }

  function escolherRegiao(origem, enderecos) {
    if (origem && isFinite(origem.lat)) {
      var r = REGIOES.filter(function (g) { return km(g.centro, [origem.lat, origem.lng]) <= g.raio; })[0];
      if (r) return r;
    }
    var texto = semAcento((enderecos || []).join(' ') + ' ' + (typeof origem === 'string' ? origem : ''));
    var cont = REGIOES.map(function (g) { return { g: g, n: g.cidades.reduce(function (s, c) { return s + texto.split(c).length - 1; }, 0) }; })
      .sort(function (a, b) { return b.n - a.n; });
    return cont[0] && cont[0].n ? cont[0].g : null;
  }

  var sqlPronto = null, bancos = {};
  function carregarSqlJs() {
    if (sqlPronto) return sqlPronto;
    sqlPronto = new Promise(function (ok, erro) {
      if (window.initSqlJs) return ok();
      var s = document.createElement('script');
      s.src = SQLJS + 'sql-wasm.js'; s.onload = ok; s.onerror = function () { erro(new Error('sql.js')); };
      document.head.appendChild(s);
    }).then(function () { return initSqlJs({ locateFile: function (f) { return SQLJS + f; } }); });
    sqlPronto.catch(function () { sqlPronto = null; });
    return sqlPronto;
  }
  function baixarBanco(regiao, progresso) {
    // O arquivo vem em partes (o GitHub aceita arquivos pequenos): dados/<regiao>.db.gz.0, .1, ...
    var cache = window.caches ? caches.open('logrota-ibge') : Promise.resolve(null);
    var avisou = false;
    function parte(c, i) {
      var url = BASE + 'dados/' + regiao.id + '.db.gz.' + i + '?v=' + VERSAO;
      return (c ? c.match(url) : Promise.resolve(null)).then(function (r) {
        if (r) return r.arrayBuffer();
        if (progresso && !avisou) { avisou = true; progresso('Baixando o banco de endereços de ' + regiao.nome + ' (só na primeira vez, cerca de 5 MB)...'); }
        return fetch(url).then(function (r) {
          if (!r.ok) throw new Error('banco ' + r.status);
          if (c) { try { c.put(url, r.clone()); } catch (e) {} }
          return r.arrayBuffer();
        });
      });
    }
    return cache.then(function (c) {
      var ps = []; for (var i = 0; i < (regiao.partes || 1); i++) ps.push(parte(c, i));
      return Promise.all(ps);
    }).then(function (bufs) {
      var r = new Response(new Blob(bufs));
      if (!window.DecompressionStream) throw new Error('sem DecompressionStream');
      return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    });
  }
  function abrir(regiao, progresso) {
    if (bancos[regiao.id]) return bancos[regiao.id];
    bancos[regiao.id] = Promise.all([carregarSqlJs(), baixarBanco(regiao, progresso)]).then(function (v) {
      return new v[0].Database(new Uint8Array(v[1]));
    });
    bancos[regiao.id].catch(function () { delete bancos[regiao.id]; });
    return bancos[regiao.id];
  }

  function linhasDe(db, nome) {
    var st = db.prepare('SELECT e.numero, e.lat, e.lng, b.nome FROM e JOIN bairros b ON b.id = e.bairro WHERE e.nome = ?');
    st.bind([nome]); var out = [];
    while (st.step()) { var r = st.get(); out.push([r[0], r[1] / 1e6, r[2] / 1e6, r[3] || '']); }
    st.free(); return out;
  }
  function nomesParecidos(db, nome) {
    var ult = nome.split(' ').pop(), st = db.prepare('SELECT DISTINCT nome FROM e WHERE nome LIKE ?'), c = [];
    st.bind(['%' + ult + '%']); while (st.step()) c.push(st.get()[0]); st.free();
    if (!c.length && nome.length > 3) {
      st = db.prepare('SELECT DISTINCT nome FROM e WHERE substr(nome,1,3) = ?'); st.bind([nome.slice(0, 3)]);
      while (st.step()) c.push(st.get()[0]); st.free();
    }
    var melhor = null, nota = 0.8;
    c.forEach(function (x) { var p = parecido(nome, x); if (p >= nota) { nota = p; melhor = x; } });
    return melhor;
  }
  function noTrecho(linhas, num) {
    var nums = linhas.filter(function (l) { return l[0] > 0; });
    if (num && nums.length) {
      var ex = nums.filter(function (l) { return l[0] === num; })[0];
      if (ex) return { lat: ex[1], lng: ex[2], como: 'numero', bairro: ex[3] };
      var lado = nums.filter(function (l) { return l[0] % 2 === num % 2; }); if (!lado.length) lado = nums;
      var ab = null, ac = null;
      lado.forEach(function (l) { if (l[0] < num && (!ab || l[0] > ab[0])) ab = l; if (l[0] > num && (!ac || l[0] < ac[0])) ac = l; });
      if (ab && ac && ac[0] - ab[0] <= 400) {
        var f = (num - ab[0]) / (ac[0] - ab[0]);
        return { lat: ab[1] + f * (ac[1] - ab[1]), lng: ab[2] + f * (ac[2] - ab[2]), como: 'interpolado', bairro: ab[3] };
      }
      var perto = lado.reduce(function (a, l) { return Math.abs(l[0] - num) < Math.abs(a[0] - num) ? l : a; });
      if (Math.abs(perto[0] - num) <= 100) return { lat: perto[1], lng: perto[2], como: 'vizinho', bairro: perto[3] };
    }
    var num_ = function (a, b) { return a - b; };
    var la = linhas.map(function (l) { return l[1]; }).sort(num_), ln = linhas.map(function (l) { return l[2]; }).sort(num_);
    var cont = {}, bai = '';
    linhas.forEach(function (l) { cont[l[3]] = (cont[l[3]] || 0) + 1; if (!bai || cont[l[3]] > cont[bai]) bai = l[3]; });
    return { lat: la[la.length >> 1], lng: ln[ln.length >> 1], como: 'rua', bairro: bai };
  }
  function buscar(db, endereco) {
    var p = partes(endereco);
    if (!p.nome) return null;
    var linhas = linhasDe(db, p.nome), similar = false;
    // leitura do PDF às vezes cola o tipo no nome: "RITAPITOCAI" (R ITAPITOCAI), "AVICARAI"
    var colado = /^(r|av|tv)([a-z]{4,}.*)$/.exec(p.nome);
    if (!linhas.length && colado) linhas = linhasDe(db, colado[2]);
    if (!linhas.length) {
      var n = nomesParecidos(db, p.nome);
      if (!n) return null;
      linhas = linhasDe(db, n); similar = true;
    }
    var r = null;
    if (p.bairro) {
      var mesmo = linhas.filter(function (l) { return l[3] && (l[3].indexOf(p.bairro) >= 0 || p.bairro.indexOf(l[3]) >= 0); });
      if (mesmo.length && mesmo.length < linhas.length) { r = noTrecho(mesmo, p.numero); if (r.como === 'rua') r = null; }
    }
    r = r || noTrecho(linhas, p.numero);
    r.aproximado = r.como === 'rua' || similar;
    return r;
  }

  // Bairro pelo ponto: o bairro mais comum entre os endereços do IBGE mais próximos (até ~250 m)
  var grades = {};
  function grade(regiao, db) {
    if (grades[regiao.id]) return grades[regiao.id];
    var g = {}, st = db.prepare('SELECT e.lat, e.lng, b.nome FROM e JOIN bairros b ON b.id = e.bairro');
    while (st.step()) {
      var r = st.get(), k = Math.floor(r[0] / 2000) + '|' + Math.floor(r[1] / 2000);   // células de ~200 m
      (g[k] = g[k] || []).push([r[0] / 1e6, r[1] / 1e6, r[2]]);
    }
    st.free();
    return (grades[regiao.id] = g);
  }
  function bairroPerto(g, lat, lng) {
    var ci = Math.floor(lat * 500), cj = Math.floor(lng * 500), perto = [];
    for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) (g[(ci + a) + '|' + (cj + b)] || []).forEach(function (r) {
      var d = (r[0] - lat) * (r[0] - lat) + (r[1] - lng) * (r[1] - lng);
      if (d < 6e-6) perto.push([d, r[2]]);
    });
    if (!perto.length) {  // nada a ~250 m (shopping, área grande): pega o endereço mais perto num raio maior
      for (a = -6; a <= 6; a++) for (b = -6; b <= 6; b++) (g[(ci + a) + '|' + (cj + b)] || []).forEach(function (r) {
        perto.push([(r[0] - lat) * (r[0] - lat) + (r[1] - lng) * (r[1] - lng), r[2]]);
      });
      if (!perto.length) return '';
      perto.sort(function (x, y) { return x[0] - y[0]; });
      return perto[0][1];
    }
    perto.sort(function (x, y) { return x[0] - y[0]; });
    var cont = {}, melhor = '';
    perto.slice(0, 12).forEach(function (p) { cont[p[1]] = (cont[p[1]] || 0) + 1; if (!melhor || cont[p[1]] > cont[melhor]) melhor = p[1]; });
    return melhor;
  }
  // pontos: [{lat,lng}] -> [{bairro, cidade}|null]
  function bairrosPorPontos(pontos, origem, enderecos) {
    var regiao = escolherRegiao(origem, enderecos);
    if (!regiao) return Promise.resolve(pontos.map(function () { return null; }));
    return abrir(regiao).then(function (db) {
      var g = grade(regiao, db);
      return pontos.map(function (p) {
        if (!p || !isFinite(p.lat) || !isFinite(p.lng)) return null;
        var b = bairroPerto(g, +p.lat, +p.lng);
        return b ? { bairro: b, cidade: regiao.nome } : null;
      });
    }).catch(function () { return pontos.map(function () { return null; }); });
  }

  // enderecos: lista de textos. Devolve {regiao, pontos:[{lat,lng,como,aproximado}|null]} (pontos vazio se não houver banco)
  function localizar(enderecos, origem, progresso) {
    var regiao = escolherRegiao(origem, enderecos);
    if (!regiao) return Promise.resolve({ regiao: null, pontos: [] });
    return abrir(regiao, progresso).then(function (db) {
      return { regiao: regiao.nome, pontos: enderecos.map(function (e) { try { var r = buscar(db, e); if (r) r.cidade = regiao.nome; return r; } catch (x) { return null; } }) };
    }).catch(function () { return { regiao: null, pontos: [] }; });
  }

  window.LogRotaIBGE = { localizar: localizar, bairrosPorPontos: bairrosPorPontos, buscar: buscar, partes: partes, nomeRua: nomeRua, regioes: REGIOES };
})();
