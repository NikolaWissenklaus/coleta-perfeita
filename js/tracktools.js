// gera um EventId
function trackGenerateEventId() {
  var c =
    typeof window !== 'undefined'
      ? window.crypto || window.msCrypto
      : typeof crypto !== 'undefined'
        ? crypto
        : null;

  // 1. Padrão nativo em HTTPS (navegadores modernos)
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }

  // 2. Fallback síncrono UUID v4 (HTTP local ou navegadores antigos)
  if (c && typeof c.getRandomValues === 'function' && typeof Uint8Array !== 'undefined') {
    var bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    var hex = '';
    for (var i = 0; i < bytes.length; i++) {
      var h = bytes[i].toString(16);
      hex += h.length === 1 ? '0' + h : h;
    }

    return (
      hex.slice(0, 8) + '-' +
      hex.slice(8, 12) + '-' +
      hex.slice(12, 16) + '-' +
      hex.slice(16, 20) + '-' +
      hex.slice(20)
    );
  }

  // 3. Último recurso síncrono
  return new Date().getTime() + '-' + Math.random().toString(36).slice(2, 11);
}

// =============================================================================

// pega o Timestamp
function trackGetTimestamp(inSeconds) {
  var ms = Date.now ? Date.now() : new Date().getTime();
  return inSeconds ? Math.floor(ms / 1000) : ms;
}

// =============================================================================

//pega uid
function trackGetUid() {
  try {
    if (typeof uid !== 'undefined' && uid) return uid;
    const salvo = localStorage.getItem('abacatemucho:uid');
    return /^[0-9a-f]{64}$/.test(salvo || '') ? salvo : null;
  } catch (e) {
    return null;
  }
}

// =============================================================================

// fluxos
// API COMPLETA:
//   setFluxo(valor)   -> grava; retorna true se o cookie realmente persistiu
//   carregarFluxo()   -> relê o cookie para a variável "fluxo" (roda sozinha no load)
//   limparFluxo()     -> apaga o cookie
//   fluxoStatus()     -> diagnóstico: valor, se o cookie funciona, se é 1st-party etc.
(function () {
  "use strict";

  var NOME_SIMPLES = "fluxo";
  var NOME_HOST = "__Host-fluxo"; // versão reforçada usada em HTTPS
  var CHAVE_TESTE = "__fluxo_teste__";
  var MS_POR_DIA = 86400000;

  var ultimaFonte = ""; // nome do cookie de onde o valor veio/foi gravado
  var ultimoErro = "";  // "" | "tamanho" | "bloqueado"

  // ---------- utilidades compatíveis com navegadores antigos ----------

  // trim próprio para não depender de String.prototype.trim (IE8-)
  function trim(s) {
    return String(s).replace(/^[\s﻿\xA0]+|[\s﻿\xA0]+$/g, "");
  }

  function ehHttps() {
    try { return window.location.protocol === "https:"; } catch (e) { return false; }
  }

  // Detecta se a página está dentro de um iframe. Em iframe de OUTRO domínio o
  // cookie deixa de ser first-party de fato (vira contexto de terceiro e pode
  // ser bloqueado). Se o acesso a window.top lança, é iframe cross-origin.
  function emIframe() {
    try { return window.self !== window.top; } catch (e) { return true; }
  }

  // Lê a configuração na hora do uso (permite definir window.fluxoConfig depois)
  function conf(chave, padrao) {
    var c;
    try { c = window.fluxoConfig; } catch (e) { c = null; }
    if (c && typeof c === "object" && c[chave] !== undefined && c[chave] !== null) {
      return c[chave];
    }
    return padrao;
  }

  // Limite prático de um cookie é ~4096 bytes (nome + valor + atributos).
  // Deixo folga para os atributos.
  function cabe(valorCodificado) {
    return (NOME_HOST.length + valorCodificado.length) < 4000;
  }

  function codifica(v) { return encodeURIComponent(v); }

  function decodifica(v) {
    // um cookie corrompido (ex.: "%" solto) faria decodeURIComponent lançar erro
    // e derrubar o script — por isso devolvemos o valor bruto em caso de falha
    try { return decodeURIComponent(v); } catch (e) { return v; }
  }

  // Data no formato UTC exigido por "expires" (compatível com navegadores antigos)
  function expiresUTC(dias) {
    var d = new Date();
    d.setTime(d.getTime() + dias * MS_POR_DIA);
    return d.toUTCString();
  }

  // ---------- leitura do cookie ----------

  // Retorna o valor BRUTO (ainda codificado) de um cookie, ou null se não existir.
  // "raw" é usado só nos testes para forçar um document.cookie específico.
  function leCookieBruto(nome, raw) {
    var todos;
    if (typeof raw === "string") { todos = raw; }
    else { try { todos = document.cookie; } catch (e) { return null; } }
    if (!todos) return null;

    var partes = todos.split(";");
    for (var i = 0; i < partes.length; i++) {
      var p = trim(partes[i]);
      var eq = p.indexOf("=");
      var chave = (eq === -1) ? p : p.substring(0, eq);
      if (chave === nome) {
        return (eq === -1) ? "" : p.substring(eq + 1);
      }
    }
    return null;
  }

  // Procura o valor: primeiro o reforçado (__Host-), depois o simples.
  // Retorna a string já decodificada, ou null se não houver nenhum.
  function leValor() {
    var nomes = [NOME_HOST, NOME_SIMPLES];
    for (var i = 0; i < nomes.length; i++) {
      var bruto = leCookieBruto(nomes[i]);
      if (bruto !== null) {
        ultimaFonte = nomes[i];
        return decodifica(bruto);
      }
    }
    ultimaFonte = "";
    return null;
  }

  // ---------- escrita do cookie ----------

  // Escreve um cookie e CONFIRMA lendo de volta (navegador com cookie bloqueado
  // aceita o "document.cookie =" sem erro, mas o cookie não aparece depois).
  // Recebe o valor JÁ codificado. Retorna true só se a leitura de volta bater.
  function escreve(nome, valorCodificado, dias, comSecure, dominio, sameSite) {
    try {
      var c = nome + "=" + valorCodificado + "; path=/";
      if (dias > 0) {
        c += "; max-age=" + Math.floor(dias * 86400); // moderno e preciso
        c += "; expires=" + expiresUTC(dias);         // compat. com navegador antigo
      } // dias <= 0  => cookie de sessão (sem expires/max-age)
      if (dominio) c += "; domain=" + dominio;
      c += "; SameSite=" + sameSite;
      if (comSecure) c += "; Secure";
      document.cookie = c;
      return leCookieBruto(nome) === valorCodificado;
    } catch (e) {
      return false;
    }
  }

  // Apaga um cookie (expira no passado). Para remover um "__Host-" ou qualquer
  // cookie Secure, a exclusão também precisa mandar Secure em HTTPS.
  function apaga(nome, dominio) {
    try {
      var c = nome + "=; path=/; max-age=0" +
        "; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax";
      if (dominio) c += "; domain=" + dominio;
      if (ehHttps()) c += "; Secure";
      document.cookie = c;
    } catch (e) {}
  }

  // Testa, de forma isolada, se cookies funcionam agora (grava, lê, apaga)
  function suportaCookie() {
    try {
      var seguro = ehHttps() ? "; Secure" : "";
      document.cookie = CHAVE_TESTE + "=1; path=/; SameSite=Lax" + seguro;
      var ok = leCookieBruto(CHAVE_TESTE) === "1";
      document.cookie = CHAVE_TESTE + "=; path=/; max-age=0; SameSite=Lax" + seguro;
      return ok;
    } catch (e) {
      return false;
    }
  }

  // Grava o valor no melhor cookie possível, em cascata. Retorna true se persistiu.
  function grava(valorBruto) {
    var enc = codifica(valorBruto);
    if (!cabe(enc)) { ultimoErro = "tamanho"; return false; }

    var dias = Number(conf("cookieDias", 1));
    if (dias !== dias) dias = 1; // NaN -> padrão
    var sameSite = String(conf("sameSite", "Lax"));
    var dominio = conf("dominio", null);

    // 1) HTTPS sem domínio custom: usa "__Host-" (first-party/host-only/secure
    //    garantidos pelo próprio navegador). É a opção mais segura.
    if (ehHttps() && !dominio) {
      if (escreve(NOME_HOST, enc, dias, true, null, sameSite)) {
        ultimaFonte = NOME_HOST;
        ultimoErro = "";
        // remove uma versão simples antiga (ex.: setada quando o site era HTTP)
        // só se ela realmente existir, para não fazer escrita à toa a cada load
        if (leCookieBruto(NOME_SIMPLES) !== null) apaga(NOME_SIMPLES, null);
        return true;
      }
    }

    // 2) Nome simples com os melhores atributos possíveis para o protocolo atual
    if (escreve(NOME_SIMPLES, enc, dias, ehHttps(), dominio, sameSite)) {
      ultimaFonte = NOME_SIMPLES;
      ultimoErro = "";
      return true;
    }

    // 3) Se um domínio custom foi configurado e falhou, tenta host-only
    if (dominio && escreve(NOME_SIMPLES, enc, dias, ehHttps(), null, sameSite)) {
      ultimaFonte = NOME_SIMPLES;
      ultimoErro = "";
      return true;
    }

    ultimoErro = "bloqueado";
    return false;
  }

  // ---------- API pública ----------

  // Variável global pedida. Acessível como "fluxo" em qualquer script da página.
  window.fluxo = "";

  // Define o valor: atualiza a variável (sempre) e grava no cookie.
  // Retorna true se o cookie realmente persistiu; false se o navegador bloqueou
  // ou o valor não coube — em ambos os casos a variável em memória fica preenchida
  // para a página atual.
  window.setFluxo = function (valor) {
    window.fluxo = String(valor);
    return grava(window.fluxo);
  };

  // Relê o cookie para a variável "fluxo". Roda automaticamente ao carregar.
  // Ao encontrar um valor, regrava o cookie para renovar a validade (expiração
  // deslizante) — mantém o cookie vivo para quem visita com frequência e ajuda
  // contra o limite de ~7 dias que o Safari impõe a cookies criados por JS.
  window.carregarFluxo = function () {
    var v = leValor();
    window.fluxo = (v === null) ? "" : v;
    if (window.fluxo !== "") {
      grava(window.fluxo); // renova validade; ignora o retorno de propósito
    }
    return window.fluxo;
  };

  // Apaga o valor de todas as variações possíveis do cookie e zera a variável.
  window.limparFluxo = function () {
    window.fluxo = "";
    ultimaFonte = "";
    ultimoErro = "";
    apaga(NOME_HOST, null);
    apaga(NOME_SIMPLES, conf("dominio", null));
    apaga(NOME_SIMPLES, null);
  };

  // Diagnóstico completo — útil para conferir em produção se está tudo certo.
  window.fluxoStatus = function () {
    return {
      valor: window.fluxo,          // valor atual
      suporta: suportaCookie(),     // o navegador está aceitando cookies agora?
      primeiraParte: !emIframe(),   // true = contexto first-party (fora de iframe)
      https: ehHttps(),             // conexão segura?
      nomeCookie: ultimaFonte || (ehHttps() && !conf("dominio", null) ? NOME_HOST : NOME_SIMPLES),
      erro: ultimoErro              // "" | "tamanho" | "bloqueado"
    };
  };

  // ---------- inicialização ----------

  window.carregarFluxo();

  // Ao voltar pela seta "voltar" do navegador, a página pode ser restaurada do
  // cache (bfcache) com o valor antigo congelado em memória — relê o cookie para
  // refletir mudanças feitas na outra página.
  if (window.addEventListener) {
    window.addEventListener("pageshow", function (e) {
      if (e && e.persisted) window.carregarFluxo();
    });
  }
})();

// =============================================================================

