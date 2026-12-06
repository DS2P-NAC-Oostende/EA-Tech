// =============================================================
// nac-stats.js - anonieme gebruiksmeting voor de NAC-apps
// -------------------------------------------------------------
// LEERMODUS - wat doet dit bestand?
//  1. Het houdt bij WAT er in de app gebruikt wordt: welke video's,
//     welke recepten, welk tabblad, waarop gezocht wordt.
//  2. Het stuurt die tellingen in pakketjes naar een Apps Script-adres,
//     dat ze in de Sheet "NAC - statistieken" zet.
//  3. De admin-pagina leest die Sheet weer uit.
//
// ANONIEM. Er wordt GEEN naam, GEEN e-mail en GEEN vast nummer per
// toestel opgeslagen. Het sessienummer is willekeurig en verdwijnt zodra
// het tabblad sluit; na het sluiten is niets meer aan elkaar te knopen.
// Apps Script geeft ons het IP-adres van de bezoeker niet, dus dat komt
// ook nergens terecht. Daardoor zijn dit geen persoonsgegevens en is er
// geen AVG-dossier nodig. Wie dat wil veranderen moet dat eerst binnen
// Defensie laten goedkeuren.
//
// DIT BESTAND IS VOOR ALLE VIER DE APPS GELIJK. Alleen de regel EINDPUNT
// hieronder moet één keer ingevuld worden. De app herkent zichzelf aan
// het webadres.
//
// NIETS METEN OP JOUW EIGEN TOESTEL?
//   Open de app één keer met ?nacstats=uit achter het adres. Dan meet
//   hij op dat toestel nooit meer mee en vervuil je je eigen cijfers niet.
//   Terugdraaien: ?nacstats=aan
//
// CONTROLEREN OF HET WERKT?
//   Open de app met ?nacstats=diag en kijk in de console (F12).
//   Elke gebeurtenis komt er met "nac-stats" bij te staan.
// =============================================================

(function () {
    "use strict";

    // ---------- Instellen ----------

    // Hier het adres van de Apps Script-webapp invullen (eindigt op /exec).
    var EINDPUNT = "https://script.google.com/macros/s/AKfycbx_SXeLWHj86bRZi9Q63i9ZbAXRTyF7XW-4SR8UNvPT85erlZwpmmTYfAe2ZVH3-2bRcQ/exec";

    // Welk stuk van het webadres hoort bij welke app. Staat de app ergens
    // anders, dan valt hij terug op "onbekend" en zie je dat in de admin.
    var APPS = [
        ["ea-cateringv3", "catering"],
        ["ea-nmw", "nmw"],
        ["ea-tech", "tech"],
        ["ea-deck", "deck"]
    ];

    var MAX_WACHTRIJ = 200;      // nooit meer dan dit onverzonden bewaren
    var MAX_PER_PAKKET = 40;     // nooit meer dan dit in één verzending
    var WACHT_MS = 8000;         // zoveel wachten en dan pas versturen
    var SLEUTEL_WACHT = "nac-stats-wacht";
    var SLEUTEL_UIT = "nac-stats-uit";
    var SLEUTEL_SESSIE = "nac-stats-sessie";

    // ---------- Kleine hulpjes ----------

    function veilig(fn) { try { return fn(); } catch (e) { return null; } }
    function nu() { return new Date().toISOString(); }

    function param(naam) {
        return veilig(function () { return new URLSearchParams(location.search).get(naam); });
    }

    function kort(tekst, max) {
        tekst = String(tekst == null ? "" : tekst).replace(/\s+/g, " ").trim();
        return tekst.length > max ? tekst.slice(0, max) : tekst;
    }

    // ---------- Aan of uit ----------

    var vraag = param("nacstats");
    if (vraag === "uit") veilig(function () { localStorage.setItem(SLEUTEL_UIT, "1"); });
    if (vraag === "aan") veilig(function () { localStorage.removeItem(SLEUTEL_UIT); });

    var diag = vraag === "diag";
    function log() {
        if (!diag) return;
        var a = ["nac-stats"].concat([].slice.call(arguments));
        veilig(function () { console.log.apply(console, a); });
    }

    if (veilig(function () { return localStorage.getItem(SLEUTEL_UIT); })) {
        log("staat uit op dit toestel");
        return;
    }
    if (!EINDPUNT || EINDPUNT.indexOf("http") !== 0) {
        log("geen eindpunt ingevuld, er wordt niets verstuurd");
        return;
    }

    // ---------- Wie zijn we? ----------

    function welkeApp() {
        var forceer = param("nacstats-app");
        if (forceer) return kort(forceer, 20);
        var host = location.hostname;
        if (!host || host === "localhost" || host === "127.0.0.1" || location.protocol === "file:") return "test";
        var pad = location.pathname.toLowerCase();
        for (var i = 0; i < APPS.length; i++) {
            if (pad.indexOf(APPS[i][0]) !== -1) return APPS[i][1];
        }
        return "onbekend";
    }
    
    function welkePagina() {
        var pad = location.pathname;
        // Een adres dat op / eindigt is het beginscherm. Zonder deze regel
        // pakken we de mapnaam van de app ("ea-cateringv3") als paginanaam.
        if (/\/$/.test(pad)) return "index";
        var deel = pad.split("/").filter(Boolean).pop() || "index";
        if (!/\.html?$/i.test(deel)) return "index";     // mapnaam, geen bestandsnaam
        return kort(deel.replace(/\.html?$/i, "").toLowerCase(), 40);
    }

    function welkeTaal() {
        return kort(veilig(function () { return localStorage.getItem("nac-lang"); }) || "nl", 5);
    }

    function welkToestel() {
        var grof = veilig(function () { return matchMedia("(pointer: coarse)").matches; });
        var smal = Math.min(screen.width || 0, screen.height || 0);
        if (grof && smal && smal < 600) return "telefoon";
        if (grof) return "tablet";
        return "desktop";
    }

    function welkeWeergave() {
        var standalone = veilig(function () { return matchMedia("(display-mode: standalone)").matches; })
            || veilig(function () { return navigator.standalone; });
        return standalone ? "webapp" : "browser";
    }

    function sessie() {
        var s = veilig(function () { return sessionStorage.getItem(SLEUTEL_SESSIE); });
        if (!s) {
            s = Math.random().toString(36).slice(2, 10);
            veilig(function () { sessionStorage.setItem(SLEUTEL_SESSIE, s); });
        }
        return s;
    }

    var APP = welkeApp();
    var PAGINA = welkePagina();
    var SESSIE = sessie();
    var TOESTEL = welkToestel();
    var WEERGAVE = welkeWeergave();
    var START = Date.now();

    // ---------- Wachtrij en versturen ----------

    var rij = [];
    var timer = null;

    function leesWacht() {
        var opgeslagen = veilig(function () { return JSON.parse(localStorage.getItem(SLEUTEL_WACHT) || "[]"); });
        return Array.isArray(opgeslagen) ? opgeslagen : [];
    }
    function schrijfWacht(lijst) {
        veilig(function () {
            if (!lijst.length) localStorage.removeItem(SLEUTEL_WACHT);
            else localStorage.setItem(SLEUTEL_WACHT, JSON.stringify(lijst.slice(-MAX_WACHTRIJ)));
        });
    }

    function meet(type, sleutel, extra) {
        rij.push({
            tijd: nu(),
            app: APP,
            pagina: PAGINA,
            sessie: SESSIE,
            type: kort(type, 20),
            sleutel: kort(sleutel, 120),
            extra: kort(extra, 120),
            taal: welkeTaal(),
            toestel: TOESTEL,
            weergave: WEERGAVE
        });
        log("gemeten", type, sleutel, extra || "");
        if (rij.length >= MAX_PER_PAKKET) return verstuur("vol");
        if (!timer) timer = setTimeout(function () { timer = null; verstuur("wachttijd"); }, WACHT_MS);
    }

    // Bewaren vóór het versturen: mislukt de verbinding, dan gaat de
    // meting niet verloren maar reist hij mee met de volgende keer.
    function verstuur(waarom) {
        if (timer) { clearTimeout(timer); timer = null; }
        var alles = leesWacht().concat(rij);
        rij = [];
        if (!alles.length) return;

        var nuVerzenden = alles.slice(0, MAX_PER_PAKKET);
        var rest = alles.slice(MAX_PER_PAKKET);
        schrijfWacht(alles);                       // eerst veilig wegzetten

        var pakket = JSON.stringify({ v: 1, app: APP, rijen: nuVerzenden });
        var gelukt = false;

        gelukt = !!veilig(function () {
            if (!navigator.sendBeacon) return false;
            // text/plain: dan vraagt de browser geen voorafgaande CORS-toestemming,
            // en Apps Script kan die toestemming niet geven.
            return navigator.sendBeacon(EINDPUNT, new Blob([pakket], { type: "text/plain;charset=UTF-8" }));
        });

        if (!gelukt) {
            veilig(function () {
                fetch(EINDPUNT, {
                    method: "POST",
                    mode: "no-cors",
                    keepalive: true,
                    headers: { "Content-Type": "text/plain;charset=UTF-8" },
                    body: pakket
                }).then(function () { schrijfWacht(rest); }).catch(function () { });
            });
        } else {
            schrijfWacht(rest);
        }

        log("verstuurd (" + waarom + "):", nuVerzenden.length, "regels", gelukt ? "" : "(via fetch)");
    }

    // ---------- Wat meten we? ----------

    // 1. Bezoek
    meet("bezoek", PAGINA, document.referrer && document.referrer.indexOf(location.hostname) === -1 ? "extern" : "");

    // 2. Video geopend. Elke video - uit de lijst, uit een recept of uit een
    //    receptstap - gaat via hetzelfde venster, dus dit ene punt ziet alles.
    var laatsteVideo = { id: "", tijd: 0 };
    function kijkNaarVideo(frame) {
        var iframe = frame.querySelector("iframe");
        var poster = frame.querySelector("a.video-poster");
        var id = "";
        if (iframe && iframe.src) { var m = iframe.src.match(/embed\/([\w-]{6,})/); if (m) id = m[1]; }
        if (!id && poster && poster.href) { var p = poster.href.match(/[?&]v=([\w-]{6,})/); if (p) id = p[1]; }
        if (!id) return;
        if (id === laatsteVideo.id && Date.now() - laatsteVideo.tijd < 5000) return;   // dubbel
        laatsteVideo = { id: id, tijd: Date.now() };
        var titelEl = document.getElementById("videoTitel");
        var vanuit = document.body.classList.contains("rc-modus") ? "recept" : "lijst";
        meet("video", id, (titelEl ? titelEl.textContent : "") + " | " + vanuit);
    }

    // 3. Recept geopend.
    var laatsteRecept = { naam: "", tijd: 0 };
    function kijkNaarRecept() {
        var kop = document.querySelector("#rcRecept .rc-recept-kop h2");
        if (!kop) { laatsteRecept = { naam: "", tijd: 0 }; return; }   // terug naar de lijst
        var naam = kort(kop.textContent, 120);
        if (!naam) return;
        // toonRecept() tekent opnieuw bij elke verandering van het aantal
        // personen; daarom hetzelfde recept niet binnen 30 seconden dubbel.
        if (naam === laatsteRecept.naam && Date.now() - laatsteRecept.tijd < 30000) return;
        laatsteRecept = { naam: naam, tijd: Date.now() };
        var cat = document.querySelector("#rcRecept .rc-recept-cat");
        meet("recept", naam, cat ? cat.textContent : "");
    }

    function hangObserverOp(el, werk) {
        if (!el || el.dataset.nacStats) return;
        el.dataset.nacStats = "1";
        var mo = new MutationObserver(function () { veilig(werk); });
        mo.observe(el, { childList: true, subtree: true });
        log("kijkt mee met", el.id || el.tagName);
    }

    function zoekObservers() {
        var frame = document.getElementById("videoFrame");
        if (frame) hangObserverOp(frame, function () { kijkNaarVideo(frame); });
        var rc = document.getElementById("receptenView");
        if (rc) hangObserverOp(rc, kijkNaarRecept);
    }

    // 4. Klikken: tabbladen, categorieën, tools, taal, favorieten.
    document.addEventListener("click", function (e) {
        veilig(function () {
            var t = e.target;

            var tab = t.closest && t.closest('[role="tab"]');
            if (tab) return meet("tab", kort(tab.id || tab.textContent, 40), "");

            var favTab = t.closest && t.closest(".fav-tab");
            if (favTab) return meet("tab", "favorieten", "");

            var tool = t.closest && t.closest("[data-tool]");
            if (tool) return meet("tool", kort(tool.dataset.tool, 40), kort(tool.textContent, 60));

            var taal = t.closest && t.closest(".lang-btn");
            if (taal) return meet("taalwissel", kort(taal.dataset.lang || taal.textContent, 10), welkeTaal());

            var ster = t.closest && t.closest(".fav-ster");
            if (ster) {
                var kaart = ster.closest(".video-card");
                // even wachten: de app zet de sterstand zelf pas na deze klik
                return setTimeout(function () {
                    veilig(function () {
                        var aan = ster.getAttribute("aria-pressed") === "true";
                        meet("favoriet", kaart && kaart.dataset.id ? kaart.dataset.id : "?", aan ? "aan" : "uit");
                    });
                }, 0);
            }

            var cat = t.closest && t.closest("#categorieMenu .tab-btn");
            if (cat && !cat.classList.contains("fav-tab")) {
                var naam = cat.cloneNode(true);
                veilig(function () { var tl = naam.querySelector(".teller"); if (tl) tl.remove(); });
                return meet("categorie", kort(naam.textContent, 60), "");
            }
        });
    }, true);

    // 5. Zoeken. Pas meten als het typen stilvalt, anders krijg je
    //    "k", "ka", "kab", "kabe"... in de lijst.
    var zoekTimers = {};
    var zoekLaatst = {};

    // Elk zoekveld houdt zijn aantal treffers op een eigen plek bij:
    //   teller  = element waar het getal in staat
    //   leegAls = staat dit element op "verborgen", dan waren er nul treffers
    //   telIn   = geen getal op het scherm: dan tellen we de resultaatregels zelf
    var ZOEKVELDEN = {
        zoekveld: { waar: "videos", teller: "aantal" },
        rcZoek: { waar: "recepten", teller: "rcResAantal", leegAls: "rcResultaten" },
        blZoek: { waar: "bestellijst", telIn: "blResultaten" }
    };

    function treffersVan(opzet) {
        if (opzet.leegAls) {
            var vak = document.getElementById(opzet.leegAls);
            if (vak && vak.hidden) return "0";
        }
        if (opzet.teller) {
            var el = document.getElementById(opzet.teller);
            var t = el ? el.textContent.trim() : "";
            var m = t.match(/\d+/);
            if (m) return m[0];
            if (t) return "0";               // tekst zonder cijfer = "niets gevonden"
            return "?";
        }
        if (opzet.telIn) {
            var bak = document.getElementById(opzet.telIn);
            if (!bak) return "?";
            return String(bak.querySelectorAll(":scope > *").length);
        }
        return "?";
    }

    document.addEventListener("input", function (e) {
        var opzet = ZOEKVELDEN[e.target && e.target.id];
        if (!opzet) return;
        var waar = opzet.waar;
        var tekst = kort(e.target.value, 60).toLowerCase();
        clearTimeout(zoekTimers[waar]);
        if (tekst.length < 3) return;
        zoekTimers[waar] = setTimeout(function () {
            veilig(function () {
                if (zoekLaatst[waar] === tekst) return;
                zoekLaatst[waar] = tekst;
                // Zoekopdrachten met nul treffers zijn de interessantste:
                // daar zoekt iemand iets wat er niet in staat.
                meet("zoek", tekst, waar + " | " + treffersVan(opzet));
            });
        }, 1500);
    }, true);

    // 6. Installatie als webapp.
    window.addEventListener("appinstalled", function () { veilig(function () { meet("installatie", APP, ""); }); });

    // 7. Hoe lang bleef men? En alles wat nog in de wachtrij staat eruit.
    var afgerond = false;
    function afronden() {
        if (afgerond) return;
        afgerond = true;
        var sec = Math.round((Date.now() - START) / 1000);
        if (sec > 3 && sec < 7200) meet("duur", String(Math.round(sec / 5) * 5), PAGINA);
        verstuur("afsluiten");
    }

    document.addEventListener("visibilitychange", function () {
        if (document.visibilityState === "hidden") { verstuur("weggeklikt"); }
    });
    window.addEventListener("pagehide", afronden);
    window.addEventListener("beforeunload", afronden);

    // ---------- Starten ----------
    zoekObservers();
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () { veilig(zoekObservers); });
    }
    // Het receptenscherm wordt pas gebouwd als iemand dat tabblad opent.
    var pogingen = 0;
    var herhaal = setInterval(function () {
        veilig(zoekObservers);
        if (++pogingen > 120) clearInterval(herhaal);      // na 2 minuten ophouden
    }, 1000);

    log("gestart", { app: APP, pagina: PAGINA, toestel: TOESTEL, weergave: WEERGAVE, taal: welkeTaal() });
})();
