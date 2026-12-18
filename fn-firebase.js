/* Fio Nobre: camada compatível com o Firebase (auth + firestore) usando o Supabase.
   Os dados ficam na tabela fn_docs (owner, col, id, data). Cada conta vê só os próprios dados. */
(function () {
  var CFG = window.FN_CONFIG || {};
  var sb = window.supabase.createClient(CFG.url, CFG.key, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "fio-nobre-auth" }
  });
  window.FN_SB = sb;

  /* ---------- utilidades ---------- */
  function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function igual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function erroFs(e, code) {
    var x = new Error((e && e.message) || String(e || "erro"));
    x.code = code || "unavailable";
    return x;
  }
  function novoId() {
    var c = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", s = "";
    var r = new Uint8Array(20); crypto.getRandomValues(r);
    for (var i = 0; i < 20; i++) s += c[r[i] % c.length];
    return s;
  }
  function partes(path) { return String(path).split("/").filter(Boolean); }
  function pegar(obj, segs) {
    var v = obj;
    for (var i = 0; i < segs.length; i++) { if (v == null || typeof v !== "object") return undefined; v = v[segs[i]]; }
    return v;
  }
  function pôr(obj, segs, val) {
    var o = obj;
    for (var i = 0; i < segs.length - 1; i++) {
      if (o[segs[i]] == null || typeof o[segs[i]] !== "object" || Array.isArray(o[segs[i]])) o[segs[i]] = {};
      o = o[segs[i]];
    }
    if (val === undefined) delete o[segs[segs.length - 1]]; else o[segs[segs.length - 1]] = val;
  }
  function plano(v) { return v && typeof v === "object" && !Array.isArray(v); }
  function mesclar(base, novo) {
    var out = plano(base) ? base : {};
    Object.keys(novo).forEach(function (k) {
      var v = novo[k];
      if (plano(v) && plano(out[k])) out[k] = mesclar(out[k], v);
      else if (v === undefined) delete out[k];
      else out[k] = v;
    });
    return out;
  }

  /* ---------- auth ---------- */
  var usuario = null, sessao = null, authPronto, ouvintesAuth = [];
  function embrulhar(s) {
    if (!s || !s.user) return null;
    return {
      uid: s.user.id,
      email: s.user.email,
      displayName: (s.user.user_metadata && s.user.user_metadata.nome) || null,
      getIdToken: function () { return sb.auth.getSession().then(function (r) { return (r.data.session && r.data.session.access_token) || ""; }); }
    };
  }
  function definir(s) {
    sessao = s; usuario = embrulhar(s);
    if (usuario) {
      window.BRAVA_ADMIN_UID = usuario.uid;
      var nm = (usuario.displayName || String(usuario.email || "").split("@")[0].replace(/[._-]+/g, " ")).trim();
      nm = nm.replace(/\b\w/g, function (c) { return c.toUpperCase(); });
      var pp = nm.split(/\s+/).filter(Boolean);
      window.FN_NOME = nm || "Profissional";
      window.FN_PRIMEIRO = pp[0] || "";
      window.FN_INI = ((pp[0] || "")[0] || "") + ((pp.length > 1 ? pp[pp.length - 1] : "")[0] || "");
      window.FN_INI = window.FN_INI.toUpperCase() || "FN";
    }
  }
  authPronto = sb.auth.getSession().then(function (r) { definir(r.data.session); }, function () { definir(null); });
  sb.auth.onAuthStateChange(function (ev, s) {
    var antes = usuario && usuario.uid;
    definir(s);
    if ((usuario && usuario.uid) !== antes) { ouvintesAuth.slice().forEach(function (f) { try { f(usuario); } catch (e) { console.error(e); } }); ligarTempoReal(); }
  });
  var AUTH = {
    get currentUser() { return usuario; },
    onAuthStateChanged: function (cb) {
      var vivo = true;
      authPronto.then(function () { if (vivo) { ouvintesAuth.push(cb); try { cb(usuario); } catch (e) { console.error(e); } } });
      return function () { vivo = false; var i = ouvintesAuth.indexOf(cb); if (i >= 0) ouvintesAuth.splice(i, 1); };
    },
    signInWithEmailAndPassword: function (email, senha) {
      return sb.auth.signInWithPassword({ email: email, password: senha }).then(function (r) {
        if (r.error) throw erroFs(r.error, "auth/invalid-credential");
        definir(r.data.session); return { user: usuario };
      });
    },
    signOut: function () { return sb.auth.signOut().then(function () { definir(null); }); }
  };

  /* ---------- cache e ouvintes ---------- */
  var cache = {};          // col -> { completo: bool, docs: {id: data} }
  var carregando = {};     // col -> promise
  var ouvDoc = {};         // "col\u0000id" -> [fn]
  var ouvCol = {};         // col -> [fn]
  function cx(col) { return cache[col] || (cache[col] = { completo: false, docs: {} }); }
  function meta() { return { fromCache: false, hasPendingWrites: false, isEqual: function () { return false; } }; }

  function lerColecao(col) {
    if (cx(col).completo) return Promise.resolve();
    if (carregando[col]) return carregando[col];
    var todos = [], passo = 1000;
    function pagina(i) {
      return sb.from("fn_docs").select("id,data").eq("col", col).order("id").range(i, i + passo - 1).then(function (r) {
        if (r.error) throw erroFs(r.error);
        todos = todos.concat(r.data || []);
        if ((r.data || []).length === passo) return pagina(i + passo);
      });
    }
    carregando[col] = pagina(0).then(function () {
      var c = cx(col);
      todos.forEach(function (row) { if (!(row.id in c.docs)) c.docs[row.id] = row.data; });
      c.completo = true; delete carregando[col];
    }, function (e) { delete carregando[col]; throw e; });
    return carregando[col];
  }
  function lerDoc(col, id) {
    var c = cx(col);
    if (c.completo || Object.prototype.hasOwnProperty.call(c.docs, id)) return Promise.resolve(c.docs[id]);
    return sb.from("fn_docs").select("data").eq("col", col).eq("id", id).maybeSingle().then(function (r) {
      if (r.error) throw erroFs(r.error);
      c.docs[id] = r.data ? r.data.data : undefined;
      return c.docs[id];
    });
  }
  function avisar(col, id) {
    (ouvDoc[col + "\u0000" + id] || []).slice().forEach(function (f) { f(); });
    (ouvCol[col] || []).slice().forEach(function (f) { f(); });
  }
  function localmente(col, id, data) {
    var c = cx(col), antes = c.docs[id];
    c.docs[id] = data; // undefined = sabemos que não existe
    if (!igual(antes, data)) avisar(col, id);
  }

  /* gravações em fila por documento */
  var filas = {}, pendentes = {};
  function enfileirar(chave, fn) {
    pendentes[chave] = (pendentes[chave] || 0) + 1;
    var p = (filas[chave] || Promise.resolve()).catch(function () {}).then(fn);
    filas[chave] = p;
    function fim() { setTimeout(function () { if (!--pendentes[chave]) delete pendentes[chave]; }, 1500); }
    p.then(fim, fim);
    return p;
  }
  function gravarServidor(col, id, data) {
    if (!usuario) return Promise.reject(erroFs("sem login", "permission-denied"));
    if (data === undefined) {
      return sb.from("fn_docs").delete().eq("col", col).eq("id", id).then(function (r) { if (r.error) throw erroFs(r.error); });
    }
    return sb.from("fn_docs").upsert({ owner: usuario.uid, col: col, id: id, data: data, updated_at: new Date().toISOString() }, { onConflict: "owner,col,id" })
      .then(function (r) { if (r.error) throw erroFs(r.error); });
  }
  function mudar(col, id, fazer) {
    return enfileirar(col + "\u0000" + id, function () {
      return lerDoc(col, id).then(function (atual) {
        var novo = fazer(clone(atual));
        localmente(col, id, novo);
        return gravarServidor(col, id, novo).catch(function (e) {
          // volta ao que está no servidor
          delete cx(col).docs[id];
          cx(col).completo = false;
          lerDoc(col, id).then(function () { avisar(col, id); });
          throw e;
        });
      });
    });
  }

  /* tempo real entre aparelhos */
  var canal = null;
  function ligarTempoReal() {
    if (canal) { try { sb.removeChannel(canal); } catch (e) {} canal = null; }
    cache = {};
    if (!usuario) return;
    canal = sb.channel("fn-docs-" + usuario.uid)
      .on("postgres_changes", { event: "*", schema: "public", table: "fn_docs", filter: "owner=eq." + usuario.uid }, function (p) {
        var row = p.new && p.new.col ? p.new : p.old;
        if (!row || !row.col) return;
        var c = cache[row.col];
        if (!c) return;
        if (pendentes[row.col + "\u0000" + row.id]) return; // eco da nossa própria gravação
        var novo = p.eventType === "DELETE" ? undefined : p.new.data;
        var antes = c.docs[row.id];
        c.docs[row.id] = novo;
        if (!igual(antes, novo)) avisar(row.col, row.id);
      })
      .subscribe();
  }
  authPronto.then(ligarTempoReal);

  /* ---------- snapshots ---------- */
  function snapDoc(ref, data) {
    return {
      id: ref.id, ref: ref, exists: data !== undefined, metadata: meta(),
      data: function () { return data === undefined ? undefined : clone(data); },
      get: function (campo) { return data === undefined ? undefined : clone(pegar(data, String(campo).split("."))); }
    };
  }

  /* ---------- referências ---------- */
  function FieldPath() { this.segs = Array.prototype.slice.call(arguments); }
  FieldPath.documentId = function () { return new FieldPath("__name__"); };
  function segsDe(f) { return f instanceof FieldPath ? f.segs : String(f).split("."); }

  function DocRef(path) {
    var p = partes(path);
    if (p.length % 2 !== 0) throw erroFs("caminho de documento inválido: " + path, "invalid-argument");
    this.id = p[p.length - 1];
    this._col = p.slice(0, -1).join("/");
    this.path = p.join("/");
    this.parent = null;
  }
  DocRef.prototype.collection = function (c) { return new ColRef(this.path + "/" + c); };
  DocRef.prototype.get = function () {
    var self = this;
    return lerDoc(this._col, this.id).then(function (d) { return snapDoc(self, d); });
  };
  DocRef.prototype.set = function (data, opts) {
    var novo = clone(data || {}), merge = opts && (opts.merge || opts.mergeFields);
    return mudar(this._col, this.id, function (atual) { return merge ? mesclar(atual || {}, novo) : novo; }).then(function () {});
  };
  DocRef.prototype.update = function () {
    var a = Array.prototype.slice.call(arguments), pares = [];
    if (a.length === 1 && plano(a[0])) Object.keys(a[0]).forEach(function (k) { pares.push([k.split("."), clone(a[0][k])]); });
    else for (var i = 0; i < a.length; i += 2) pares.push([segsDe(a[i]), clone(a[i + 1])]);
    return mudar(this._col, this.id, function (atual) {
      if (atual === undefined) throw erroFs("documento não existe", "not-found");
      pares.forEach(function (pr) { pôr(atual, pr[0], pr[1]); });
      return atual;
    }).then(function () {});
  };
  DocRef.prototype.delete = function () {
    return mudar(this._col, this.id, function () { return undefined; }).then(function () {});
  };
  DocRef.prototype.onSnapshot = function (a, b) {
    var next = typeof a === "function" ? a : (a && a.next), err = typeof a === "function" ? b : (a && a.error);
    var self = this, chave = this._col + "\u0000" + this.id, vivo = true, ult;
    function emitir() {
      if (!vivo) return;
      lerDoc(self._col, self.id).then(function (d) {
        if (!vivo) return;
        var s = JSON.stringify(d === undefined ? null : d);
        if (s === ult) return; ult = s;
        try { next && next(snapDoc(self, d)); } catch (e) { console.error(e); }
      }, function (e) { err && err(e); });
    }
    (ouvDoc[chave] = ouvDoc[chave] || []).push(emitir);
    setTimeout(emitir, 0);
    return function () { vivo = false; var l = ouvDoc[chave] || [], i = l.indexOf(emitir); if (i >= 0) l.splice(i, 1); };
  };

  function Query(col, filtros, ordem, lim) {
    this._col = col; this._f = filtros || []; this._o = ordem || []; this._l = lim || 0;
  }
  Query.prototype.where = function (f, op, v) { return new Query(this._col, this._f.concat([[segsDe(f), op, clone(v)]]), this._o, this._l); };
  Query.prototype.orderBy = function (f, d) { return new Query(this._col, this._f, this._o.concat([[segsDe(f), d === "desc" ? -1 : 1]]), this._l); };
  Query.prototype.limit = function (n) { return new Query(this._col, this._f, this._o, n); };
  function valor(id, data, segs) { return segs.length === 1 && segs[0] === "__name__" ? id : pegar(data, segs); }
  function cmp(a, b) {
    if (a === b) return 0;
    if (a === undefined || a === null) return -1;
    if (b === undefined || b === null) return 1;
    if (typeof a === typeof b) return a < b ? -1 : a > b ? 1 : 0;
    var ordem = ["boolean", "number", "string", "object"];
    return ordem.indexOf(typeof a) - ordem.indexOf(typeof b);
  }
  function passa(id, data, f) {
    var v = valor(id, data, f[0]), op = f[1], x = f[2];
    switch (op) {
      case "==": return igual(v, x);
      case "!=": return v !== undefined && !igual(v, x);
      case "<": return v !== undefined && v !== null && cmp(v, x) < 0;
      case "<=": return v !== undefined && v !== null && cmp(v, x) <= 0;
      case ">": return v !== undefined && v !== null && cmp(v, x) > 0;
      case ">=": return v !== undefined && v !== null && cmp(v, x) >= 0;
      case "in": return (x || []).some(function (y) { return igual(v, y); });
      case "not-in": return v !== undefined && !(x || []).some(function (y) { return igual(v, y); });
      case "array-contains": return Array.isArray(v) && v.some(function (y) { return igual(y, x); });
      case "array-contains-any": return Array.isArray(v) && v.some(function (y) { return (x || []).some(function (z) { return igual(y, z); }); });
    }
    return false;
  }
  Query.prototype._rodar = function () {
    var self = this, c = cx(this._col);
    var lista = Object.keys(c.docs).filter(function (id) { return c.docs[id] !== undefined; }).map(function (id) { return { id: id, data: c.docs[id] }; });
    lista = lista.filter(function (d) { return self._f.every(function (f) { return passa(d.id, d.data, f); }); });
    if (this._o.length) {
      lista = lista.filter(function (d) { return self._o.every(function (o) { return valor(d.id, d.data, o[0]) !== undefined; }); });
      lista.sort(function (a, b) {
        for (var i = 0; i < self._o.length; i++) { var r = cmp(valor(a.id, a.data, self._o[i][0]), valor(b.id, b.data, self._o[i][0])) * self._o[i][1]; if (r) return r; }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    } else lista.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
    if (this._l) lista = lista.slice(0, this._l);
    return lista;
  };
  Query.prototype._snap = function (lista, anteriores) {
    var col = this._col;
    var docs = lista.map(function (d) { return snapDoc(new DocRef(col + "/" + d.id), d.data); });
    return {
      docs: docs, size: docs.length, empty: !docs.length, metadata: meta(), query: this,
      forEach: function (fn) { docs.forEach(fn); },
      docChanges: function () {
        var out = [], ant = anteriores || {}, novos = {};
        docs.forEach(function (d, i) {
          novos[d.id] = 1;
          if (!(d.id in ant)) out.push({ type: "added", doc: d, oldIndex: -1, newIndex: i });
          else if (ant[d.id].s !== JSON.stringify(d.data())) out.push({ type: "modified", doc: d, oldIndex: ant[d.id].i, newIndex: i });
        });
        Object.keys(ant).forEach(function (id) {
          if (!novos[id]) out.push({ type: "removed", doc: snapDoc(new DocRef(col + "/" + id), ant[id].d), oldIndex: ant[id].i, newIndex: -1 });
        });
        return out;
      }
    };
  };
  Query.prototype.get = function () {
    var self = this;
    return lerColecao(this._col).then(function () { return self._snap(self._rodar(), null); });
  };
  Query.prototype.onSnapshot = function (a, b) {
    var next = typeof a === "function" ? a : (a && a.next), err = typeof a === "function" ? b : (a && a.error);
    var self = this, col = this._col, vivo = true, ult = null, anteriores = null, agendado = false;
    function emitir() {
      if (!vivo || agendado) return;
      agendado = true;
      setTimeout(function () {
        agendado = false;
        if (!vivo) return;
        lerColecao(col).then(function () {
          if (!vivo) return;
          var lista = self._rodar(), s = JSON.stringify(lista);
          if (s === ult) return; ult = s;
          var snap = self._snap(lista, anteriores);
          anteriores = {};
          lista.forEach(function (d, i) { anteriores[d.id] = { i: i, s: JSON.stringify(d.data), d: d.data }; });
          try { next && next(snap); } catch (e) { console.error(e); }
        }, function (e) { err && err(e); });
      }, 0);
    }
    (ouvCol[col] = ouvCol[col] || []).push(emitir);
    emitir();
    return function () { vivo = false; var l = ouvCol[col] || [], i = l.indexOf(emitir); if (i >= 0) l.splice(i, 1); };
  };

  function ColRef(path) {
    var p = partes(path);
    Query.call(this, p.join("/"));
    this.id = p[p.length - 1];
    this.path = p.join("/");
  }
  ColRef.prototype = Object.create(Query.prototype);
  ColRef.prototype.doc = function (id) { return new DocRef(this.path + "/" + (id || novoId())); };
  ColRef.prototype.add = function (data) { var r = this.doc(); return r.set(data).then(function () { return r; }); };

  function Batch() { this.ops = []; }
  Batch.prototype.set = function (r, d, o) { this.ops.push(function () { return r.set(d, o); }); return this; };
  Batch.prototype.update = function () { var a = arguments, r = a[0], rest = Array.prototype.slice.call(a, 1); this.ops.push(function () { return r.update.apply(r, rest); }); return this; };
  Batch.prototype.delete = function (r) { this.ops.push(function () { return r.delete(); }); return this; };
  Batch.prototype.commit = function () { return Promise.all(this.ops.map(function (f) { return f(); })).then(function () {}); };

  var FS = {
    doc: function (p) { return new DocRef(p); },
    collection: function (p) { return new ColRef(p); },
    batch: function () { return new Batch(); },
    runTransaction: function (fn) {
      var t = {
        get: function (r) { return r.get(); },
        set: function (r, d, o) { r.set(d, o); return t; },
        update: function () { var r = arguments[0]; r.update.apply(r, Array.prototype.slice.call(arguments, 1)); return t; },
        delete: function (r) { r.delete(); return t; }
      };
      return Promise.resolve(fn(t));
    },
    settings: function () {}, enablePersistence: function () { return Promise.resolve(); }
  };

  function firestore() { return FS; }
  firestore.FieldPath = FieldPath;
  firestore.FieldValue = {
    serverTimestamp: function () { return new Date().toISOString(); },
    delete: function () { return undefined; }
  };
  window.firebase = {
    apps: [],
    initializeApp: function (c) { var a = { name: "[DEFAULT]", options: c }; this.apps.push(a); return a; },
    auth: function () { return AUTH; },
    firestore: firestore
  };
})();
