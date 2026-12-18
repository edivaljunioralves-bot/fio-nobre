/* Fio Nobre: agenda própria no lugar do Gendo.
   O app foi feito para conversar com o Gendo; aqui as mesmas chamadas são respondidas pelo próprio app,
   guardando serviços e bloqueios no banco do Fio Nobre (documento app/fn-agenda). */
(function () {
  var SERV_PADRAO = [
    { id: "s1", nome: "Aplicação de prótese capilar", valor: 450, dur: 120 },
    { id: "s2", nome: "Manutenção da prótese", valor: 180, dur: 60 },
    { id: "s3", nome: "Higienização da prótese", valor: 120, dur: 45 },
    { id: "s4", nome: "Retoque de cor", valor: 120, dur: 60 },
    { id: "s5", nome: "Corte e acabamento", valor: 70, dur: 40 },
    { id: "s6", nome: "Barba", valor: 50, dur: 30 }
  ];
  /* serviços: a mesma lista de Mais → Serviços (documento app/servicos) */
  var servicos = null;
  window.FN_SERV_V = 0;
  function db() {
    return new Promise(function (ok) { (function espera() { window.claude && window.claude.use ? ok() : setTimeout(espera, 50); })(); })
      .then(function () { return window.claude.use("db"); });
  }
  var servPronto = new Promise(function (ok) {
    db().then(function (d) {
      var r = d.doc("app/servicos"), primeira = true;
      r.onSnapshot(function (s) {
        var l = s.exists && Array.isArray((s.data() || {}).lista) ? s.data().lista : null;
        if (!l && primeira) { l = SERV_PADRAO.slice(); r.set({ lista: l, aplicPlano: 0, atualizado: new Date().toISOString() }).catch(function () {}); }
        primeira = false;
        if (l) { servicos = l; window.FN_SERV_V++; }
        ok();
      }, function () { ok(); });
    }, function () { ok(); });
  });
  var dados = null, carregando = null;
  function ref() { return db().then(function (d) { return d.doc("app/fn-agenda"); }); }
  function ler() {
    if (dados) return Promise.resolve(dados);
    if (carregando) return carregando;
    carregando = Promise.all([ref().then(function (r) { return r.get(); }), servPronto]).then(function (x) {
      var s = x[0], d = (s.exists && s.data()) || {};
      dados = { bloqueios: Array.isArray(d.bloqueios) ? d.bloqueios : [], seq: +d.seq || 1000 };
      carregando = null; return dados;
    }, function (e) { carregando = null; throw e; });
    return carregando;
  }
  function gravar() { return ref().then(function (r) { return r.set(JSON.parse(JSON.stringify(dados))); }); }
  function prox() { dados.seq = (dados.seq || 1000) + 1; return String(dados.seq); }
  function prof() { return { id: "11", nome: window.FN_NOME || "Profissional", foto: "" }; }
  try { localStorage.removeItem("brava-gendo-cat"); } catch (e) {}

  window.FN_GENDO = function (fn, corpo) {
    corpo = corpo || {};
    var acao = corpo.acao;
    return ler().then(function (d) {
      if (fn === "gendo-dados") {
        return { v: 2, fnv: window.FN_SERV_V, em: new Date().toISOString(), clientes: [], profissionais: [prof()],
          servicos: (servicos || []).filter(function (s) { return s && s.nome; }).map(function (s) { return { id: String(s.id || s.nome), nome: s.nome, valor: +s.valor || 0, tempo: +s.dur || +s.tempo || 30, resp: null, img: "" }; }) };
      }
      if (fn !== "gendo-agenda") return { ok: false, erro: "Função não disponível no Fio Nobre." };
      if (acao === "criar") { var id = prox(); return gravar().then(function () { return { ok: true, gendo: { j: { data: { id: id } } } }; }); }
      if (acao === "status" || acao === "excluir") return { ok: true };
      if (acao === "editar") return { ok: true, id: corpo.id || "", mesmoId: true };
      if (acao === "comanda") return { ok: true, comanda: {} };
      if (acao === "bloqueios") return { ok: true, bloqueios: d.bloqueios.slice() };
      if (acao === "bloquear") {
        var x = corpo.dados || {};
        d.bloqueios.push({ id: prox(), start: x.data + " " + x.hora_inicio, end: x.data + " " + x.hora_fim, resp: String(x.id_responsavel || "11"), title: "Bloqueio - " + (x.descricao || "Horário indisponível") });
        var lim = Date.now() - 60 * 864e5;
        d.bloqueios = d.bloqueios.filter(function (b) { return Date.parse(String(b.end).replace(" ", "T")) > lim; });
        return gravar().then(function () { return { ok: true }; });
      }
      if (acao === "excluir-bloqueio") {
        d.bloqueios = d.bloqueios.filter(function (b) { return String(b.id) !== String(corpo.id); });
        return gravar().then(function () { return { ok: true }; });
      }
      return { ok: false, erro: "Recurso do Gendo não existe no Fio Nobre." };
    });
  };

  /* chamadas que iam para os robôs do Brava (WhatsApp, Gendo) ficam desligadas */
  var f0 = window.fetch;
  window.fetch = function (u) {
    var url = String(u && u.url || u || "");
    if (/jirrdtmuepobvmcdiaxa\.supabase\.co|\.adm\.gendo\.app|corsproxy\.io|allorigins\.win/.test(url)) {
      return Promise.resolve(new Response(JSON.stringify({ ok: false, desligado: true, mensagens: [], enviadas: [] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    return f0.apply(this, arguments);
  };
})();
