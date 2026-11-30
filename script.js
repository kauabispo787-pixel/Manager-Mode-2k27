'use strict';

/* ---------- Proteções: sem zoom e sem cópia (campos de digitação continuam livres) ---------- */
(function () {
  const editable = t => !!(t && t.closest && t.closest('input, textarea, [contenteditable="true"]'));
  ['contextmenu', 'selectstart', 'dragstart', 'copy', 'cut'].forEach(ev =>
    document.addEventListener(ev, e => { if (!editable(e.target)) e.preventDefault(); }));
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(ev =>
    document.addEventListener(ev, e => e.preventDefault()));
  document.addEventListener('touchmove', e => { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  document.addEventListener('wheel', e => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  document.addEventListener('keydown', e => {
    const k = (e.key || '').toLowerCase();
    if (k === 'f12') { e.preventDefault(); return; }
    if ((e.ctrlKey || e.metaKey) && ['c', 'x', 'u', 's', 'p', 'a', '+', '-', '=', '0'].includes(k) && !editable(e.target)) e.preventDefault();
  });
})();

/* ==========================================================
   MANAGER MODE — Simulador de Futebol
   Modos: Amistoso • Editar • Carreira
   ========================================================== */

/* ---------- Utilidades ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let RNG = Math.random;
const rnd = () => RNG();
const ri = (a, b) => Math.floor(rnd() * (b - a + 1)) + a;
const pick = a => a[Math.floor(rnd() * a.length)];
const clone = o => JSON.parse(JSON.stringify(o));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hexOk = (c, d) => (/^#[0-9a-f]{6}$/i.test(c) ? c : d);
let uidN = 0;
const uid = () => 'p' + Date.now().toString(36) + (uidN++).toString(36) + Math.floor(Math.random() * 1679616).toString(36);

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sem armazenamento */ } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignora */ } }
};

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------- Fotos salvas no aparelho (IndexedDB), para funcionar sem internet ---------- */
const PH = { db: null, map: new Map() };
function phOpen() {
  return new Promise(res => {
    try {
      const r = indexedDB.open('mm_photos', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('p');
      r.onsuccess = () => { PH.db = r.result; res(true); };
      r.onerror = () => res(false); r.onblocked = () => res(false);
    } catch (e) { res(false); }
  });
}
async function phLoad() {
  if (!(await phOpen())) return;
  await new Promise(res => {
    try {
      const req = PH.db.transaction('p', 'readonly').objectStore('p').openCursor();
      req.onsuccess = () => { const c = req.result; if (c) { PH.map.set(c.key, c.value); c.continue(); } else res(); };
      req.onerror = () => res();
    } catch (e) { res(); }
  });
}
function phSave(dataUrl) {
  if (!PH.db) return dataUrl;
  const key = 'idb:' + uid();
  PH.map.set(key, dataUrl);
  try { PH.db.transaction('p', 'readwrite').objectStore('p').put(dataUrl, key); }
  catch (e) { PH.map.delete(key); return dataUrl; }
  return key;
}
const photoSrc = ph => (!ph ? null : ph.startsWith('idb:') ? (PH.map.get(ph) || null) : ph);
const isLocalPhoto = ph => typeof ph === 'string' && (ph.startsWith('data:') || ph.startsWith('idb:'));
const isUrlPhoto = ph => typeof ph === 'string' && /^https?:\/\//i.test(ph);
const embedPhoto = ph => (typeof ph === 'string' && ph.startsWith('idb:') ? (PH.map.get(ph) || undefined) : ph);

function migrateTeamPhotos(t) {
  let changed = false;
  const mv = o => { if (o && typeof o.photo === 'string' && o.photo.startsWith('data:')) { o.photo = phSave(o.photo); changed = true; } };
  t.players.forEach(mv); mv(t.coach);
  return changed;
}

let phRoute = 0;
async function phFetchBlob(url) {
  const enc = encodeURIComponent(url);
  const routes = [url, `https://api.allorigins.win/raw?url=${enc}`, `https://corsproxy.io/?url=${enc}`, `https://api.codetabs.com/v1/proxy?quest=${enc}`];
  const order = routes.map((_, i) => i).sort((a, b) => (a === phRoute ? -1 : b === phRoute ? 1 : a - b));
  for (const i of order) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 9000);
    try {
      const r = await fetch(routes[i], { signal: ctl.signal });
      if (!r.ok) continue;
      const blob = await r.blob();
      if (blob.size > 300 && (blob.type === '' || /image/.test(blob.type))) { phRoute = i; return blob; }
    } catch (e) { /* tenta a próxima rota */ }
    finally { clearTimeout(timer); }
  }
  throw new Error('sem acesso à foto');
}
function phShrink(blob) {
  return new Promise((res, rej) => {
    const u = URL.createObjectURL(blob), img = new Image();
    img.onload = () => {
      try {
        const S = 112, c = document.createElement('canvas'); c.width = c.height = S;
        const g = c.getContext('2d'); g.fillStyle = '#e6e9f2'; g.fillRect(0, 0, S, S);
        const r = Math.min(img.width, img.height);
        g.drawImage(img, (img.width - r) / 2, (img.height - r) * 0.1, r, r, 0, 0, S, S);
        res(c.toDataURL('image/jpeg', 0.78));
      } catch (e) { rej(e); }
      URL.revokeObjectURL(u);
    };
    img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('imagem inválida')); };
    img.src = u;
  });
}
async function phDownloadTeam(t, onProgress) {
  const items = [...t.players, t.coach].filter(x => x && isUrlPhoto(x.photo));
  let i = 0, done = 0, ok = 0;
  const worker = async () => {
    while (i < items.length) {
      const it = items[i++];
      try { it.photo = phSave(await phShrink(await phFetchBlob(it.photo))); ok++; } catch (e) { /* mantém o link */ }
      done++; if (onProgress) onProgress(done, items.length, ok);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { total: items.length, ok };
}

/* ==========================================================
   IDIOMAS (Português, English, Español)
   Os textos do jogo estão em português no código. Este módulo os traduz na tela
   (texto, placeholders, títulos) com um dicionário e padrões do tipo "Rodada {} de {}".
   ========================================================== */
const LANGS = { pt: 'Português', en: 'English', es: 'Español', fr: 'Français', id: 'Bahasa Indonesia' };
const HTML_LANG = { pt: 'pt-BR', en: 'en', es: 'es', fr: 'fr', id: 'id' };
const I18_COL = { en: 1, es: 2, fr: 3, id: 4 };
let LANG = (store.get('mm_lang') || 'pt');
if (!LANGS[LANG]) LANG = 'pt';
const I18N_DATA = [["(em andamento)", "(in progress)", "(en curso)", "(en cours)", "(sedang berlangsung)"], ["(nível {})", "(level {})", "(nivel {})", "(niveau {})", "(level {})"], ["(usado se não vier valor de mercado)", "(used when no market value comes)", "(se usa si no llega valor de mercado)", "(utilisé si aucune valeur marchande n'est fournie)", "(dipakai jika tidak ada nilai pasar)"], ["({} titulares)", "({} starters)", "({} titulares)", "({} titulaires)", "({} inti)"], ["({} titular)", "({} starter)", "({} titular)", "({} titulaire)", "({} inti)"], ["+ Jogador", "+ Player", "+ Jugador", "+ Joueur", "+ Pemain"], ["+ Novo time", "+ New team", "+ Nuevo equipo", "+ Nouvelle équipe", "+ Tim baru"], ["? (goleiro só troca com goleiro)", "? (a goalkeeper can only be swapped for a goalkeeper)", "? (el portero solo se cambia por otro portero)", "? (un gardien ne peut être remplacé que par un gardien)", "? (kiper hanya bisa diganti kiper)"], ["A busca por link usa um serviço intermediário gratuito (allorigins ou corsproxy), porque o FotMob bloqueia o acesso direto pelo navegador. As fotos vêm do FotMob (só pelo link). Com \"Salvar no aparelho\" elas ficam guardadas e aparecem sem internet; se algum jogador ficar só com as iniciais, use \"Baixar fotos deste time\". Fotos que você enviou e suas edições são mantidas ao atualizar.", "The link search uses a free intermediary service (allorigins or corsproxy), because FotMob blocks direct access from the browser. Photos come from FotMob (link only). With \"Save on device\" they are stored and show up offline; if a player ends up with just initials, use \"Download photos for this team\". Photos you uploaded and your edits are kept when updating.", "La búsqueda por enlace usa un servicio intermediario gratuito (allorigins o corsproxy), porque FotMob bloquea el acceso directo desde el navegador. Las fotos vienen de FotMob (solo por enlace). Con \"Guardar en el dispositivo\" se quedan guardadas y aparecen sin internet; si algún jugador queda solo con las iniciales, usa \"Descargar fotos de este equipo\". Las fotos que subiste y tus ediciones se mantienen al actualizar.", "La recherche par lien utilise un service intermédiaire gratuit (allorigins ou corsproxy), car FotMob bloque l'accès direct depuis le navigateur. Les photos viennent de FotMob (par lien uniquement). Avec « Enregistrer sur l'appareil », elles sont conservées et s'affichent hors ligne ; si un joueur n'a que ses initiales, utilisez « Télécharger les photos de cette équipe ». Les photos que vous avez envoyées et vos modifications sont conservées lors de la mise à jour.", "Pencarian lewat tautan memakai layanan perantara gratis (allorigins atau corsproxy), karena FotMob memblokir akses langsung dari peramban. Foto berasal dari FotMob (hanya lewat tautan). Dengan \"Simpan di perangkat\" foto tersimpan dan tampil tanpa internet; jika ada pemain yang hanya punya inisial, gunakan \"Unduh foto tim ini\". Foto yang Anda unggah dan suntingan Anda tetap tersimpan saat memperbarui."], ["A diretoria perdeu a paciência com {} após {} temporada{}. Todo técnico tem uma segunda chance.", "The board lost patience with {} after {} season{}. Every manager deserves a second chance.", "La directiva perdió la paciencia con {} tras {} temporada{}. Todo entrenador merece una segunda oportunidad.", "La direction a perdu patience avec {} après {} saison{}. Tout entraîneur mérite une seconde chance.", "Manajemen kehilangan kesabaran terhadap {} setelah {} musim. Setiap pelatih berhak mendapat kesempatan kedua."], ["A escalação é montada automaticamente. Para escolher os titulares, use a aba Elenco.", "The lineup is picked automatically. To choose the starters, use the Squad tab.", "La alineación se arma automáticamente. Para elegir los titulares, usa la pestaña Plantilla.", "La composition est choisie automatiquement. Pour choisir les titulaires, utilisez l'onglet Effectif.", "Susunan pemain dipilih otomatis. Untuk memilih pemain inti, gunakan tab Skuad."], ["A fase eliminatória começa depois da fase de liga.", "The knockout stage starts after the league phase.", "La fase eliminatoria empieza después de la fase de liga.", "La phase finale commence après la phase de ligue.", "Babak gugur dimulai setelah fase liga."], ["A sala já tem dois jogadores.", "The room already has two players.", "La sala ya tiene dos jugadores.", "La salle a déjà deux joueurs.", "Ruangan sudah memiliki dua pemain."], ["Aguardando o outro jogador entrar com o código", "Waiting for the other player to join with code", "Esperando a que el otro jugador entre con el código", "En attente de l'autre joueur avec le code", "Menunggu pemain lain masuk dengan kode"], ["Aguardando o outro jogador...", "Waiting for the other player...", "Esperando al otro jugador...", "En attente de l'autre joueur...", "Menunggu pemain lain..."], ["Ainda não há gols nesta temporada.", "There are no goals this season yet.", "Todavía no hay goles esta temporada.", "Aucun but pour l'instant cette saison.", "Belum ada gol musim ini."], ["Ajuste na aba Elenco.", "Adjust it in the Squad tab.", "Ajústalo en la pestaña Plantilla.", "Ajustez-la dans l'onglet Effectif.", "Atur di tab Skuad."], ["Amarelos", "Yellow cards", "Amarillas", "Cartons jaunes", "Kartu kuning"], ["Amistoso", "Friendly", "Amistoso", "Amical", "Persahabatan"], ["Apagar a carreira salva?", "Delete the saved career?", "¿Borrar la carrera guardada?", "Supprimer la carrière enregistrée ?", "Hapus karier yang tersimpan?"], ["Apagar carreira salva", "Delete saved career", "Borrar carrera guardada", "Supprimer la carrière enregistrée", "Hapus karier tersimpan"], ["Apita o árbitro. Começa o jogo!", "The referee blows the whistle. The match begins!", "Pita el árbitro. ¡Comienza el partido!", "L'arbitre siffle. Le match commence !", "Wasit meniup peluit. Pertandingan dimulai!"], ["Arquivo inválido. Use um JSON exportado pelo jogo.", "Invalid file. Use a JSON exported by the game.", "Archivo no válido. Usa un JSON exportado por el juego.", "Fichier invalide. Utilisez un JSON exporté par le jeu.", "File tidak valid. Gunakan JSON yang diekspor oleh permainan."], ["Arquivo inválido. Use um arquivo exportado pelo jogo ou {\"Nome\": \"URL\"}.", "Invalid file. Use a file exported by the game or {\"Name\": \"URL\"}.", "Archivo no válido. Usa un archivo exportado por el juego o {\"Nombre\": \"URL\"}.", "Fichier invalide. Utilisez un fichier exporté par le jeu ou {\"Nom\": \"URL\"}.", "File tidak valid. Gunakan file yang diekspor oleh permainan atau {\"Nama\": \"URL\"}."], ["Artilharia", "Top scorers", "Goleadores", "Meilleurs buteurs", "Pencetak gol terbanyak"], ["As salas usam um servidor público gratuito. Qualquer pessoa que souber o código consegue entrar, então não compartilhe o código com desconhecidos.", "Rooms use a free public server. Anyone who knows the code can join, so don't share the code with strangers.", "Las salas usan un servidor público gratuito. Cualquiera que sepa el código puede entrar, así que no compartas el código con desconocidos.", "Les salles utilisent un serveur public gratuit. Toute personne connaissant le code peut entrer ; ne partagez donc pas le code avec des inconnus.", "Ruangan memakai server publik gratis. Siapa pun yang tahu kodenya bisa masuk, jadi jangan bagikan kode kepada orang asing."], ["Assistência: {}", "Assist: {}", "Asistencia: {}", "Passe décisive : {}", "Assist: {}"], ["Atacantes", "Forwards", "Delanteros", "Attaquants", "Penyerang"], ["Ataque", "Attack", "Ataque", "Attaque", "Serangan"], ["Atualizar este time", "Update this team", "Actualizar este equipo", "Mettre à jour cette équipe", "Perbarui tim ini"], ["Atualizar este time com o texto", "Update this team with the text", "Actualizar este equipo con el texto", "Mettre à jour cette équipe avec le texte", "Perbarui tim ini dengan teks"], ["Avançado", "Advanced", "Avanzado", "Avancé", "Lanjutan"], ["Baixando fotos para usar sem internet...", "Downloading photos for offline use...", "Descargando fotos para usar sin internet...", "Téléchargement des photos pour une utilisation hors ligne...", "Mengunduh foto untuk dipakai tanpa internet..."], ["Baixando fotos {}/{}...", "Downloading photos {}/{}...", "Descargando fotos {}/{}...", "Téléchargement des photos {}/{}...", "Mengunduh foto {}/{}..."], ["Baixando fotos...", "Downloading photos...", "Descargando fotos...", "Téléchargement des photos...", "Mengunduh foto..."], ["Baixar fotos de todos os times", "Download photos for all teams", "Descargar fotos de todos los equipos", "Télécharger les photos de toutes les équipes", "Unduh foto semua tim"], ["Baixar fotos deste time", "Download photos for this team", "Descargar fotos de este equipo", "Télécharger les photos de cette équipe", "Unduh foto tim ini"], ["Banco vazio.", "Bench is empty.", "Banquillo vacío.", "Banc vide.", "Bangku cadangan kosong."], ["Brasil", "Brazil", "Brasil", "Brésil", "Brasil"], ["Brasil + Europa", "Brazil + Europe", "Brasil + Europa", "Brésil + Europe", "Brasil + Eropa"], ["Buscando no FotMob (testando vários caminhos)...", "Searching FotMob (trying several routes)...", "Buscando en FotMob (probando varias rutas)...", "Recherche sur FotMob (essai de plusieurs chemins)...", "Mencari di FotMob (mencoba beberapa jalur)..."], ["CARTÃO VERMELHO! {} é expulso!", "RED CARD! {} is sent off!", "¡TARJETA ROJA! ¡{} es expulsado!", "CARTON ROUGE ! {} est expulsé !", "KARTU MERAH! {} dikeluarkan dari lapangan!"], ["Calendário", "Fixtures", "Calendario", "Calendrier", "Jadwal"], ["Campanha regular. A diretoria espera mais na próxima.", "An average campaign. The board expects more next time.", "Campaña regular. La directiva espera más la próxima.", "Une campagne moyenne. La direction en attend plus la prochaine fois.", "Musim yang biasa saja. Manajemen berharap lebih musim depan."], ["Campanha ruim. A diretoria está insatisfeita.", "A poor campaign. The board is unhappy.", "Mala campaña. La directiva está descontenta.", "Une mauvaise campagne. La direction est mécontente.", "Musim yang buruk. Manajemen tidak puas."], ["Campeão", "Champion", "Campeón", "Champion", "Juara"], ["Campeão! A diretoria está nas nuvens.", "Champions! The board is over the moon.", "¡Campeón! La directiva está en las nubes.", "Champion ! La direction est aux anges.", "Juara! Manajemen sangat gembira."], ["Campo de futebol com a partida em andamento", "Football pitch with the match in progress", "Campo de fútbol con el partido en curso", "Terrain de football avec le match en cours", "Lapangan sepak bola dengan pertandingan yang sedang berlangsung"], ["Cancelar (estou pronto)", "Cancel (I'm ready)", "Cancelar (estoy listo)", "Annuler (je suis prêt)", "Batal (saya siap)"], ["Cansaço", "Fatigue", "Cansancio", "Fatigue", "Kelelahan"], ["Cartão amarelo para {}.", "Yellow card for {}.", "Tarjeta amarilla para {}.", "Carton jaune pour {}.", "Kartu kuning untuk {}."], ["Checando a expulsão de {}…", "Checking the sending-off of {}…", "Revisando la expulsión de {}…", "Vérification de l'expulsion de {}…", "Memeriksa pengusiran {}…"], ["Chute de {} bloqueado pela zaga. Escanteio.", "Shot from {} blocked by the defence. Corner.", "Remate de {} bloqueado por la defensa. Córner.", "Tir de {} bloqué par la défense. Corner.", "Tembakan {} diblok oleh pertahanan. Tendangan sudut."], ["Classificação", "Table", "Clasificación", "Classement", "Klasemen"], ["Colar texto da página", "Paste page text", "Pegar texto de la página", "Coller le texte de la page", "Tempel teks halaman"], ["Cole o link da aba \"Equipe\" do time no FotMob (exemplo: fotmob.com/teams/8514/squad/santos). O jogo traz o nome do treinador e o elenco. As fotos você coloca depois, só dos principais.", "Paste the link of the team's \"Squad\" tab on FotMob (example: fotmob.com/teams/8514/squad/santos). The game brings the manager's name and the squad. You add the photos later, only for the main players.", "Pega el enlace de la pestaña \"Plantilla\" del equipo en FotMob (ejemplo: fotmob.com/teams/8514/squad/santos). El juego trae el nombre del entrenador y la plantilla. Las fotos las pones después, solo de los principales.", "Collez le lien de l'onglet « Effectif » de l'équipe sur FotMob (exemple : fotmob.com/teams/8514/squad/santos). Le jeu récupère le nom de l'entraîneur et l'effectif. Vous ajoutez les photos ensuite, seulement pour les principaux joueurs.", "Tempel tautan tab \"Skuad\" tim di FotMob (contoh: fotmob.com/teams/8514/squad/santos). Permainan mengambil nama pelatih dan skuad. Foto ditambahkan kemudian, hanya untuk pemain utama."], ["Cole o link do time primeiro.", "Paste the team link first.", "Pega primero el enlace del equipo.", "Collez d'abord le lien de l'équipe.", "Tempel dulu tautan tim."], ["Comande um clube em ligas ou na Champions e na Europa League, escolha a tática e suba na tabela.", "Run a club in leagues or in the Champions League and Europa League, choose the tactics and climb the table.", "Dirige un club en ligas o en la Champions y la Europa League, elige la táctica y sube en la tabla.", "Dirigez un club en championnat ou en Ligue des champions et en Ligue Europa, choisissez la tactique et grimpez au classement.", "Pimpin klub di liga atau di Liga Champions dan Liga Europa, pilih taktik, dan naik di klasemen."], ["Começar", "Start", "Empezar", "Commencer", "Mulai"], ["Começar carreira", "Start career", "Empezar carrera", "Commencer la carrière", "Mulai karier"], ["Começar nova carreira", "Start a new career", "Empezar nueva carrera", "Commencer une nouvelle carrière", "Mulai karier baru"], ["Compartilhar código", "Share code", "Compartir código", "Partager le code", "Bagikan kode"], ["Competição", "Competition", "Competición", "Compétition", "Kompetisi"], ["Conectado à sala.", "Connected to the room.", "Conectado a la sala.", "Connecté à la salle.", "Terhubung ke ruangan."], ["Conectando...", "Connecting...", "Conectando...", "Connexion...", "Menghubungkan..."], ["Confiança da diretoria: {}%", "Board confidence: {}%", "Confianza de la directiva: {}%", "Confiance de la direction : {}%", "Kepercayaan manajemen: {}%"], ["Confiança {}{}", "Confidence {}{}", "Confianza {}{}", "Confiance {}{}", "Kepercayaan {}{}"], ["Confirmado pelo VAR.", "Confirmed by VAR.", "Confirmado por el VAR.", "Confirmé par la VAR.", "Dikonfirmasi oleh VAR."], ["Continuar", "Continue", "Continuar", "Continuer", "Lanjutkan"], ["Continue: {} • Temporada {}", "Continue: {} • Season {}", "Continúa: {} • Temporada {}", "Continuer : {} • Saison {}", "Lanjutkan: {} • Musim {}"], ["Contratar", "Sign", "Fichar", "Recruter", "Rekrut"], ["Cor principal", "Main colour", "Color principal", "Couleur principale", "Warna utama"], ["Cor secundária", "Secondary colour", "Color secundario", "Couleur secondaire", "Warna kedua"], ["Criar como novo time", "Create as a new team", "Crear como equipo nuevo", "Créer comme nouvelle équipe", "Buat sebagai tim baru"], ["Criar novo time com o texto", "Create new team with the text", "Crear equipo nuevo con el texto", "Créer une nouvelle équipe avec le texte", "Buat tim baru dengan teks"], ["Criar o meu", "Create my own", "Crear el mío", "Créer le mien", "Buat milik saya"], ["Criar sala", "Create room", "Crear sala", "Créer une salle", "Buat ruangan"], ["Crie uma sala e passe o código, ou entre na sala de um amigo para jogar ao vivo.", "Create a room and share the code, or join a friend's room to play live.", "Crea una sala y pasa el código, o entra en la sala de un amigo para jugar en vivo.", "Créez une salle et partagez le code, ou rejoignez la salle d'un ami pour jouer en direct.", "Buat ruangan dan bagikan kodenya, atau masuk ke ruangan teman untuk bermain langsung."], ["Código da sala", "Room code", "Código de la sala", "Code de la salle", "Kode ruangan"], ["Código da sala (toque e segure para copiar)", "Room code (tap and hold to copy)", "Código de la sala (toca y mantén para copiar)", "Code de la salle (appuyez longuement pour copier)", "Kode ruangan (tekan lama untuk menyalin)"], ["Defensivo", "Defensive", "Defensivo", "Défensif", "Bertahan"], ["Defensores", "Defenders", "Defensas", "Défenseurs", "Bek"], ["Defesa", "Defence", "Defensa", "Défense", "Pertahanan"], ["Digite o código da sala.", "Enter the room code.", "Escribe el código de la sala.", "Saisissez le code de la salle.", "Masukkan kode ruangan."], ["Elenco", "Squad", "Plantilla", "Effectif", "Skuad"], ["Elenco de referência: nomes e overall estimados, ainda não conferidos no FotMob. Corrija o que precisar.", "Reference squad: names and overall ratings are estimates, not yet checked on FotMob. Fix whatever you need.", "Plantilla de referencia: nombres y nivel estimados, aún sin comprobar en FotMob. Corrige lo que necesites.", "Effectif de référence : noms et niveaux estimés, pas encore vérifiés sur FotMob. Corrigez ce qu'il faut.", "Skuad referensi: nama dan level adalah perkiraan, belum diperiksa di FotMob. Perbaiki yang diperlukan."], ["Eliminado: {}", "Eliminated: {}", "Eliminado: {}", "Éliminé : {}", "Tersingkir: {}"], ["Eliminado:", "Eliminated:", "Eliminado:", "Éliminé :", "Tersingkir:"], ["Entra no elenco", "Joins the squad", "Entra en la plantilla", "Rejoint l'effectif", "Bergabung ke skuad"], ["Entrar", "Join", "Entrar", "Rejoindre", "Masuk"], ["Entrar em uma sala", "Join a room", "Entrar en una sala", "Rejoindre une salle", "Masuk ke ruangan"], ["Entre na minha sala do Manager Mode: {}", "Join my Manager Mode room: {}", "Entra en mi sala de Manager Mode: {}", "Rejoignez ma salle Manager Mode : {}", "Masuk ke ruangan Manager Mode saya: {}"], ["Enviar foto do treinador", "Upload manager photo", "Subir foto del entrenador", "Envoyer la photo de l'entraîneur", "Unggah foto pelatih"], ["Enviar minha foto", "Upload my photo", "Subir mi foto", "Envoyer ma photo", "Unggah foto saya"], ["Equilibrado", "Balanced", "Equilibrado", "Équilibré", "Seimbang"], ["Escalação automática com os melhores de cada posição. Toque em um jogador para montar a sua.", "Automatic lineup with the best in each position. Tap a player to build your own.", "Alineación automática con los mejores de cada posición. Toca a un jugador para armar la tuya.", "Composition automatique avec les meilleurs de chaque poste. Touchez un joueur pour composer la vôtre.", "Susunan otomatis dengan yang terbaik di setiap posisi. Ketuk pemain untuk menyusun sendiri."], ["Escalação manual. Toque em Titular para tirar e em Reserva para colocar.", "Manual lineup. Tap Starter to remove and Bench to add.", "Alineación manual. Toca Titular para quitar y Suplente para poner.", "Composition manuelle. Touchez Titulaire pour retirer et Remplaçant pour ajouter.", "Susunan manual. Ketuk Inti untuk mengeluarkan dan Cadangan untuk memasukkan."], ["Escanteios", "Corners", "Córners", "Corners", "Tendangan sudut"], ["Escolha 11 titulares (agora {}).", "Pick 11 starters (now {}).", "Elige 11 titulares (ahora {}).", "Choisissez 11 titulaires (actuellement {}).", "Pilih 11 pemain inti (sekarang {})."], ["Escolha dois times, a formação e a tática. Assista ao jogo ou veja só o resultado.", "Pick two teams, the formation and the tactics. Watch the match or just see the result.", "Elige dos equipos, la formación y la táctica. Mira el partido o ve solo el resultado.", "Choisissez deux équipes, la formation et la tactique. Regardez le match ou voyez seulement le résultat.", "Pilih dua tim, formasi, dan taktik. Tonton pertandingan atau lihat hasilnya saja."], ["Escolha seu treinador, a competição e o clube.", "Choose your manager, the competition and the club.", "Elige tu entrenador, la competición y el club.", "Choisissez votre entraîneur, la compétition et le club.", "Pilih pelatih, kompetisi, dan klub Anda."], ["Escolhendo...", "Choosing...", "Eligiendo...", "Choix en cours...", "Sedang memilih..."], ["Escolher foto", "Choose photo", "Elegir foto", "Choisir une photo", "Pilih foto"], ["Escolher um treinador", "Choose a manager", "Elegir un entrenador", "Choisir un entraîneur", "Pilih pelatih"], ["Essa troca não é possível.", "That substitution isn't possible.", "Ese cambio no es posible.", "Ce remplacement n'est pas possible.", "Pergantian ini tidak bisa dilakukan."], ["Este aparelho não suporta conexão em tempo real.", "This device doesn't support real-time connections.", "Este dispositivo no admite conexión en tiempo real.", "Cet appareil ne prend pas en charge la connexion en temps réel.", "Perangkat ini tidak mendukung koneksi waktu nyata."], ["Este time não tem fotos por link para baixar.", "This team has no linked photos to download.", "Este equipo no tiene fotos por enlace para descargar.", "Cette équipe n'a pas de photos par lien à télécharger.", "Tim ini tidak punya foto berbasis tautan untuk diunduh."], ["Estilo", "Style", "Estilo", "Style", "Gaya"], ["Estou pronto", "I'm ready", "Estoy listo", "Je suis prêt", "Saya siap"], ["Europa", "Europe", "Europa", "Europe", "Eropa"], ["Europa League", "Europa League", "Europa League", "Ligue Europa", "Liga Europa"], ["Evolução e mercado", "Progress and transfers", "Evolución y mercado", "Évolution et marché", "Perkembangan dan bursa transfer"], ["Ex.: K7M2QX", "E.g.: K7M2QX", "Ej.: K7M2QX", "Ex. : K7M2QX", "Contoh: K7M2QX"], ["Ex.: Tite Júnior", "E.g.: Tite Júnior", "Ej.: Tite Júnior", "Ex. : Tite Júnior", "Contoh: Tite Júnior"], ["Excluir este time?", "Delete this team?", "¿Eliminar este equipo?", "Supprimer cette équipe ?", "Hapus tim ini?"], ["Excluir time", "Delete team", "Eliminar equipo", "Supprimer l'équipe", "Hapus tim"], ["Exportar fotos (arquivo)", "Export photos (file)", "Exportar fotos (archivo)", "Exporter les photos (fichier)", "Ekspor foto (file)"], ["Exportar times (JSON)", "Export teams (JSON)", "Exportar equipos (JSON)", "Exporter les équipes (JSON)", "Ekspor tim (JSON)"], ["Faixa verde: classificados direto para as {}. Faixa azul: playoff em ida e volta. Sem faixa: eliminados.", "Green band: qualified straight to the {}. Blue band: two-legged play-off. No band: eliminated.", "Franja verde: clasificados directos a los {}. Franja azul: play-off de ida y vuelta. Sin franja: eliminados.", "Bande verte : qualifiés directement pour les {}. Bande bleue : barrage aller-retour. Sans bande : éliminés.", "Pita hijau: lolos langsung ke {}. Pita biru: play-off dua leg. Tanpa pita: tersingkir."], ["Faltas", "Fouls", "Faltas", "Fautes", "Pelanggaran"], ["Fase de liga", "League phase", "Fase de liga", "Phase de ligue", "Fase liga"], ["Fase de liga • Jogo {} de {}", "League phase • Match {} of {}", "Fase de liga • Partido {} de {}", "Phase de ligue • Match {} sur {}", "Fase liga • Pertandingan {} dari {}"], ["Fechar", "Close", "Cerrar", "Fermer", "Tutup"], ["Fim da temporada {}", "End of season {}", "Fin de la temporada {}", "Fin de la saison {}", "Akhir musim {}"], ["Fim de jogo", "Full time", "Final del partido", "Match terminé", "Pertandingan selesai"], ["Fim de jogo: {} {} x {} {}.", "Full time: {} {} x {} {}.", "Final del partido: {} {} x {} {}.", "Match terminé : {} {} x {} {}.", "Pertandingan selesai: {} {} x {} {}."], ["Fim do primeiro tempo: {} {} x {} {}.", "End of the first half: {} {} x {} {}.", "Final de la primera parte: {} {} x {} {}.", "Fin de la première période : {} {} x {} {}.", "Akhir babak pertama: {} {} x {} {}."], ["Final", "Final", "Final", "Finale", "Final"], ["Finalizações", "Shots", "Remates", "Tirs", "Tembakan"], ["Formação", "Formation", "Formación", "Formation", "Formasi"], ["Formação favorita", "Favourite formation", "Formación favorita", "Formation favorite", "Formasi favorit"], ["Foto do treinador removida.", "Manager photo removed.", "Foto del entrenador eliminada.", "Photo de l'entraîneur supprimée.", "Foto pelatih dihapus."], ["Foto salva.", "Photo saved.", "Foto guardada.", "Photo enregistrée.", "Foto disimpan."], ["Fotos para jogar offline", "Photos for offline play", "Fotos para jugar sin conexión", "Photos pour jouer hors ligne", "Foto untuk bermain tanpa internet"], ["Fotos removidas.", "Photos removed.", "Fotos eliminadas.", "Photos supprimées.", "Foto dihapus."], ["Fotos salvas no aparelho: {}/{}.", "Photos saved on the device: {}/{}.", "Fotos guardadas en el dispositivo: {}/{}.", "Photos enregistrées sur l'appareil : {}/{}.", "Foto tersimpan di perangkat: {}/{}."], ["GOL ANULADO", "GOAL DISALLOWED", "GOL ANULADO", "BUT ANNULÉ", "GOL DIBATALKAN"], ["GOL ANULADO! O VAR anula o gol de {}: {}.", "GOAL DISALLOWED! VAR rules out the goal by {}: {}.", "¡GOL ANULADO! El VAR anula el gol de {}: {}.", "BUT ANNULÉ ! La VAR annule le but de {} : {}.", "GOL DIBATALKAN! VAR membatalkan gol {}: {}."], ["GOOOL!", "GOOOAL!", "¡GOOOL!", "BUUUT !", "GOOOL!"], ["GOOOL! {} bate firme e balança as redes!", "GOOOAL! {} strikes it hard and shakes the net!", "¡GOOOL! ¡{} remata fuerte y sacude la red!", "BUUUT ! {} frappe fort et fait trembler les filets !", "GOOOL! {} menembak keras dan menggetarkan jaring!"], ["Gol confirmado pelo VAR", "Goal confirmed by VAR", "Gol confirmado por el VAR", "But confirmé par la VAR", "Gol dikonfirmasi oleh VAR"], ["Goleiros", "Goalkeepers", "Porteros", "Gardiens", "Kiper"], ["Gols", "Goals", "Goles", "Buts", "Gol"], ["Guarde as fotos no aparelho para aparecerem sem internet. Você também pode salvar todas num arquivo e importar depois, por exemplo ao reinstalar o app ou trocar de celular.", "Keep the photos on the device so they show without internet. You can also save them all in a file and import them later, for example when reinstalling the app or switching phones.", "Guarda las fotos en el dispositivo para que aparezcan sin internet. También puedes guardarlas todas en un archivo e importarlas después, por ejemplo al reinstalar la app o cambiar de móvil.", "Gardez les photos sur l'appareil pour qu'elles s'affichent sans internet. Vous pouvez aussi les enregistrer toutes dans un fichier et les importer plus tard, par exemple en réinstallant l'application ou en changeant de téléphone.", "Simpan foto di perangkat agar tampil tanpa internet. Anda juga bisa menyimpan semuanya dalam satu file dan mengimpornya nanti, misalnya saat memasang ulang aplikasi atau berganti ponsel."], ["Importar do FotMob", "Import from FotMob", "Importar de FotMob", "Importer depuis FotMob", "Impor dari FotMob"], ["Importar fotos (arquivo)", "Import photos (file)", "Importar fotos (archivo)", "Importer les photos (fichier)", "Impor foto (file)"], ["Importar times", "Import teams", "Importar equipos", "Importer des équipes", "Impor tim"], ["Iniciar partida", "Start match", "Iniciar partido", "Lancer le match", "Mulai pertandingan"], ["Intervalo. Ajuste a tática e toque em Pronto.", "Half-time. Adjust the tactics and tap Ready.", "Descanso. Ajusta la táctica y toca Listo.", "Mi-temps. Ajustez la tactique et touchez Prêt.", "Turun minum. Atur taktik dan ketuk Siap."], ["Intervalo. Ajuste a tática e toque em ▶ para começar o segundo tempo.", "Half-time. Adjust the tactics and tap ▶ to start the second half.", "Descanso. Ajusta la táctica y toca ▶ para empezar la segunda parte.", "Mi-temps. Ajustez la tactique et touchez ▶ pour commencer la seconde période.", "Turun minum. Atur taktik dan ketuk ▶ untuk memulai babak kedua."], ["Inverter mando", "Swap home/away", "Invertir local", "Inverser domicile/extérieur", "Tukar tuan rumah/tamu"], ["Ir para o final", "Skip to the end", "Ir al final", "Aller à la fin", "Lompat ke akhir"], ["Jogador", "Player", "Jugador", "Joueur", "Pemain"], ["Jogadores", "Players", "Jugadores", "Joueurs", "Pemain"], ["Jogadores ({})", "Players ({})", "Jugadores ({})", "Joueurs ({})", "Pemain ({})"], ["Jogar ao vivo", "Play live", "Jugar en vivo", "Jouer en direct", "Main langsung"], ["Jogo de ida: {} {} x {} {}", "First leg: {} {} x {} {}", "Partido de ida: {} {} x {} {}", "Match aller : {} {} x {} {}", "Leg pertama: {} {} x {} {}"], ["Jogo em casa", "Home match", "Partido en casa", "Match à domicile", "Pertandingan kandang"], ["Jogo fora de casa", "Away match", "Partido fuera de casa", "Match à l'extérieur", "Pertandingan tandang"], ["Jogue contra um amigo em outro aparelho. Um cria a sala e passa o código; o outro entra com ele. Os dois precisam de internet.", "Play against a friend on another device. One creates the room and shares the code; the other joins with it. Both need internet.", "Juega contra un amigo en otro dispositivo. Uno crea la sala y pasa el código; el otro entra con él. Los dos necesitan internet.", "Jouez contre un ami sur un autre appareil. L'un crée la salle et partage le code ; l'autre la rejoint avec. Les deux ont besoin d'internet.", "Bermain melawan teman di perangkat lain. Satu orang membuat ruangan dan membagikan kode; yang lain masuk dengan kode itu. Keduanya butuh internet."], ["Já existe uma carreira salva. Começar uma nova apaga a anterior. Continuar?", "A saved career already exists. Starting a new one erases the previous one. Continue?", "Ya existe una carrera guardada. Empezar una nueva borra la anterior. ¿Continuar?", "Une carrière enregistrée existe déjà. En commencer une nouvelle efface la précédente. Continuer ?", "Sudah ada karier tersimpan. Memulai yang baru akan menghapus yang lama. Lanjutkan?"], ["Já são 11 titulares. Toque em um Titular para tirar antes.", "You already have 11 starters. Tap a Starter to remove one first.", "Ya son 11 titulares. Toca un Titular para quitar antes.", "Vous avez déjà 11 titulaires. Touchez un Titulaire pour en retirer un d'abord.", "Sudah ada 11 pemain inti. Ketuk satu Inti untuk mengeluarkan dulu."], ["Lesionado", "Injured", "Lesionado", "Blessé", "Cedera"], ["Liga (todos contra todos)", "League (round-robin)", "Liga (todos contra todos)", "Championnat (tous contre tous)", "Liga (round-robin)"], ["Link do time", "Team link", "Enlace del equipo", "Lien de l'équipe", "Tautan tim"], ["Link inválido. Use um link como fotmob.com/teams/8514/squad/santos", "Invalid link. Use a link like fotmob.com/teams/8514/squad/santos", "Enlace no válido. Usa un enlace como fotmob.com/teams/8514/squad/santos", "Lien invalide. Utilisez un lien comme fotmob.com/teams/8514/squad/santos", "Tautan tidak valid. Gunakan tautan seperti fotmob.com/teams/8514/squad/santos"], ["Maiores variações do seu elenco", "Biggest changes in your squad", "Mayores variaciones de tu plantilla", "Plus grandes variations de votre effectif", "Perubahan terbesar di skuad Anda"], ["Mandante", "Home", "Local", "Domicile", "Tuan rumah"], ["Mantenha ao menos 11 jogadores.", "Keep at least 11 players.", "Mantén al menos 11 jugadores.", "Gardez au moins 11 joueurs.", "Pertahankan minimal 11 pemain."], ["Mata-mata", "Knockout", "Eliminatorias", "Phase finale", "Babak gugur"], ["Meio", "Midfield", "Medio", "Milieu", "Lini tengah"], ["Meio-campistas", "Midfielders", "Centrocampistas", "Milieux", "Gelandang"], ["Mercado da temporada {}", "Season {} transfer market", "Mercado de la temporada {}", "Marché de la saison {}", "Bursa transfer musim {}"], ["Modo Amistoso", "Friendly Mode", "Modo Amistoso", "Mode Amical", "Mode Persahabatan"], ["Modo Carreira", "Career Mode", "Modo Carrera", "Mode Carrière", "Mode Karier"], ["Modo Editar", "Edit Mode", "Modo Editar", "Mode Édition", "Mode Edit"], ["Modo Online", "Online Mode", "Modo Online", "Mode En ligne", "Mode Online"], ["Monte o confronto. Os times vêm do Modo Editar, então os seus ajustes valem aqui.", "Set up the match. Teams come from Edit Mode, so your changes apply here.", "Arma el partido. Los equipos vienen del Modo Editar, así que tus ajustes valen aquí.", "Préparez la rencontre. Les équipes viennent du Mode Édition, donc vos modifications s'appliquent ici.", "Siapkan pertandingan. Tim berasal dari Mode Edit, jadi perubahan Anda berlaku di sini."], ["Mude nomes, cores e jogadores dos times. Exporte e importe seus elencos.", "Change team names, colours and players. Export and import your squads.", "Cambia nombres, colores y jugadores de los equipos. Exporta e importa tus plantillas.", "Modifiez les noms, couleurs et joueurs des équipes. Exportez et importez vos effectifs.", "Ubah nama, warna, dan pemain tim. Ekspor dan impor skuad Anda."], ["Mude times, cores e jogadores. Tudo é salvo automaticamente neste navegador. Carreiras já iniciadas mantêm uma cópia própria dos times.", "Change teams, colours and players. Everything is saved automatically in this browser. Careers already started keep their own copy of the teams.", "Cambia equipos, colores y jugadores. Todo se guarda automáticamente en este navegador. Las carreras ya iniciadas mantienen su propia copia de los equipos.", "Modifiez équipes, couleurs et joueurs. Tout est enregistré automatiquement dans ce navigateur. Les carrières déjà commencées gardent leur propre copie des équipes.", "Ubah tim, warna, dan pemain. Semuanya tersimpan otomatis di peramban ini. Karier yang sudah dimulai menyimpan salinan tim sendiri."], ["Nenhum nome do arquivo bate com os jogadores dos seus times.", "No name in the file matches the players in your teams.", "Ningún nombre del archivo coincide con los jugadores de tus equipos.", "Aucun nom du fichier ne correspond aux joueurs de vos équipes.", "Tidak ada nama di file yang cocok dengan pemain di tim Anda."], ["Nenhuma foto por link para baixar.", "No linked photos to download.", "Ninguna foto por enlace para descargar.", "Aucune photo par lien à télécharger.", "Tidak ada foto berbasis tautan untuk diunduh."], ["Nenhuma foto salva no aparelho. Baixe as fotos primeiro.", "No photos saved on the device. Download the photos first.", "Ninguna foto guardada en el dispositivo. Descarga las fotos primero.", "Aucune photo enregistrée sur l'appareil. Téléchargez d'abord les photos.", "Tidak ada foto tersimpan di perangkat. Unduh fotonya dulu."], ["No alvo", "On target", "A puerta", "Cadrés", "Tepat sasaran"], ["No modo online, as trocas são feitas no intervalo.", "In online mode, substitutions are made at half-time.", "En el modo online, los cambios se hacen en el descanso.", "En mode en ligne, les remplacements se font à la mi-temps.", "Di mode online, pergantian pemain dilakukan saat turun minum."], ["Nome do jogador", "Player name", "Nombre del jugador", "Nom du joueur", "Nama pemain"], ["Nome do time", "Team name", "Nombre del equipo", "Nom de l'équipe", "Nama tim"], ["Nome do treinador", "Manager name", "Nombre del entrenador", "Nom de l'entraîneur", "Nama pelatih"], ["Nova carreira", "New career", "Nueva carrera", "Nouvelle carrière", "Karier baru"], ["Novo Time", "New Team", "Nuevo Equipo", "Nouvelle équipe", "Tim Baru"], ["Novo formato: fase de liga única, com 8 jogos contra 8 adversários diferentes (4 em casa e 4 fora). Os {} primeiros vão direto às {}; do {}º ao {}º jogam playoff em ida e volta. Depois, mata-mata até a final.", "New format: a single league phase, with 8 matches against 8 different opponents (4 home and 4 away). The top {} go straight to the {}; from {}th to {}th play a two-legged play-off. Then knockout until the final.", "Nuevo formato: una única fase de liga, con 8 partidos contra 8 rivales distintos (4 en casa y 4 fuera). Los {} primeros pasan directos a los {}; del {}º al {}º juegan un play-off de ida y vuelta. Después, eliminatorias hasta la final.", "Nouveau format : une seule phase de ligue, avec 8 matchs contre 8 adversaires différents (4 à domicile et 4 à l'extérieur). Les {} premiers vont directement en {} ; du {}e au {}e jouent un barrage aller-retour. Ensuite, phase finale jusqu'à la finale.", "Format baru: satu fase liga, dengan 8 pertandingan melawan 8 lawan berbeda (4 kandang dan 4 tandang). {} teratas langsung lolos ke {}; peringkat {} sampai {} bermain play-off dua leg. Lalu babak gugur hingga final."], ["Não consegui abrir essa imagem.", "I couldn't open that image.", "No pude abrir esa imagen.", "Je n'ai pas pu ouvrir cette image.", "Tidak bisa membuka gambar itu."], ["Não consegui enviar. Verifique a internet.", "I couldn't send. Check your internet.", "No pude enviar. Revisa tu internet.", "Envoi impossible. Vérifiez votre connexion internet.", "Gagal mengirim. Periksa internet Anda."], ["Não consegui ler esse link.", "I couldn't read that link.", "No pude leer ese enlace.", "Impossible de lire ce lien.", "Tidak bisa membaca tautan itu."], ["Não encontrei jogadores nesse texto. Copie a aba \"Equipe\" inteira.", "I found no players in that text. Copy the whole \"Squad\" tab.", "No encontré jugadores en ese texto. Copia la pestaña \"Plantilla\" completa.", "Aucun joueur trouvé dans ce texte. Copiez l'onglet « Effectif » en entier.", "Tidak ada pemain di teks itu. Salin seluruh tab \"Skuad\"."], ["Não foi possível importar.", "Couldn't import.", "No se pudo importar.", "Importation impossible.", "Tidak bisa mengimpor."], ["Nível", "Level", "Nivel", "Niveau", "Level"], ["Nível base:", "Base level:", "Nivel base:", "Niveau de base :", "Level dasar:"], ["O VAR rebaixa a decisão: cartão amarelo para {}.", "VAR downgrades the decision: yellow card for {}.", "El VAR rebaja la decisión: tarjeta amarilla para {}.", "La VAR rétrograde la décision : carton jaune pour {}.", "VAR menurunkan keputusan: kartu kuning untuk {}."], ["O arquivo guarda a imagem de cada jogador e treinador pelo nome, então vale para qualquer time, mesmo que ele mude de clube. Aceita também um arquivo só com links ({\"Nome\": \"URL\"}).", "The file stores each player's and manager's image by name, so it works for any team, even if they change club. It also accepts a file with only links ({\"Name\": \"URL\"}).", "El archivo guarda la imagen de cada jugador y entrenador por nombre, así que vale para cualquier equipo, aunque cambie de club. También acepta un archivo solo con enlaces ({\"Nombre\": \"URL\"}).", "Le fichier conserve l'image de chaque joueur et entraîneur par nom, il fonctionne donc pour n'importe quelle équipe, même s'il change de club. Il accepte aussi un fichier avec seulement des liens ({\"Nom\": \"URL\"}).", "File ini menyimpan gambar tiap pemain dan pelatih berdasarkan nama, jadi berlaku untuk tim mana pun, meski pindah klub. File berisi tautan saja juga diterima ({\"Nama\": \"URL\"})."], ["O goleiro", "The goalkeeper", "El portero", "Le gardien", "Kiper"], ["O nível dá um pequeno bônus ao time (de -1,5 a +1,5). Formação e estilo valem quando a CPU comanda o time e como padrão no Amistoso.", "The level gives the team a small bonus (from -1.5 to +1.5). Formation and style apply when the CPU runs the team and as defaults in Friendly.", "El nivel da un pequeño bonus al equipo (de -1,5 a +1,5). La formación y el estilo valen cuando la CPU dirige el equipo y como valor por defecto en el Amistoso.", "Le niveau donne un petit bonus à l'équipe (de -1,5 à +1,5). La formation et le style s'appliquent quand le CPU dirige l'équipe et par défaut en Amical.", "Level memberi bonus kecil bagi tim (dari -1,5 sampai +1,5). Formasi dan gaya berlaku saat CPU yang mengatur tim, dan sebagai bawaan di mode Persahabatan."], ["O outro jogador saiu da sala.", "The other player left the room.", "El otro jugador salió de la sala.", "L'autre joueur a quitté la salle.", "Pemain lain keluar dari ruangan."], ["Ofensivo", "Attacking", "Ofensivo", "Offensif", "Menyerang"], ["Oitavas", "Round of 16", "Octavos", "8es de finale", "16 besar"], ["Online • {} x {}", "Online • {} x {}", "Online • {} x {}", "En ligne • {} x {}", "Online • {} x {}"], ["Os jogadores evoluíram (ou caíram de rendimento) no intervalo. Contrate um reforço: ele substitui o jogador mais fraco da mesma posição.", "The players progressed (or declined) in the break. Sign a reinforcement: he replaces the weakest player in the same position.", "Los jugadores evolucionaron (o bajaron de rendimiento) en el parón. Ficha un refuerzo: sustituye al jugador más flojo de la misma posición.", "Les joueurs ont évolué (ou régressé) pendant la pause. Recrutez un renfort : il remplace le joueur le plus faible du même poste.", "Para pemain berkembang (atau menurun) selama jeda. Rekrut penguat: ia menggantikan pemain terlemah di posisi yang sama."], ["Outros", "Others", "Otros", "Autres", "Lainnya"], ["Overall", "Overall", "Nivel", "Niveau global", "Overall"], ["Overall do time:", "Team overall:", "Nivel del equipo:", "Niveau de l'équipe :", "Overall tim:"], ["Overall {}", "Overall {}", "Nivel {}", "Niveau {}", "Overall {}"], ["Overall {} • {} • {}", "Overall {} • {} • {}", "Nivel {} • {} • {}", "Niveau {} • {} • {}", "Overall {} • {} • {}"], ["Ovr", "Ovr", "Niv", "Niv", "Ovr"], ["Painel", "Dashboard", "Panel", "Tableau de bord", "Dasbor"], ["Participam os {} melhores times europeus.", "The {} best European teams take part.", "Participan los {} mejores equipos europeos.", "Les {} meilleures équipes européennes participent.", "{} tim Eropa terbaik ikut serta."], ["Participam {} times: os europeus seguintes no ranking e clubes brasileiros convidados para completar.", "{} teams take part: the next European sides in the ranking plus invited Brazilian clubs to fill the field.", "Participan {} equipos: los europeos siguientes en el ranking y clubes brasileños invitados para completar.", "{} équipes participent : les équipes européennes suivantes au classement et des clubs brésiliens invités pour compléter.", "{} tim ikut serta: tim Eropa berikutnya di peringkat dan klub Brasil undangan untuk melengkapi."], ["Partida", "Match", "Partido", "Match", "Pertandingan"], ["Passe de {}.", "Pass from {}.", "Pase de {}.", "Passe de {}.", "Umpan dari {}."], ["Pausar ou continuar", "Pause or resume", "Pausar o continuar", "Pause ou reprise", "Jeda atau lanjut"], ["Playoff", "Play-off", "Play-off", "Barrage", "Play-off"], ["Posição", "Position", "Posición", "Poste", "Posisi"], ["Posse de bola", "Possession", "Posesión", "Possession", "Penguasaan bola"], ["Possível gol de {}. Checando o lance…", "Possible goal by {}. Checking the play…", "Posible gol de {}. Revisando la jugada…", "But possible de {}. Vérification de l'action…", "Kemungkinan gol {}. Memeriksa kejadian…"], ["Postura", "Stance", "Postura", "Posture", "Sikap"], ["Poucos times nesta seleção (mínimo 4). Escolha outra opção ou adicione times no Modo Editar.", "Too few teams in this selection (minimum 4). Pick another option or add teams in Edit Mode.", "Pocos equipos en esta selección (mínimo 4). Elige otra opción o añade equipos en el Modo Editar.", "Trop peu d'équipes dans cette sélection (minimum 4). Choisissez une autre option ou ajoutez des équipes dans le Mode Édition.", "Terlalu sedikit tim dalam pilihan ini (minimal 4). Pilih opsi lain atau tambahkan tim di Mode Edit."], ["Pronto", "Ready", "Listo", "Prêt", "Siap"], ["Pronto para o 2º tempo", "Ready for the 2nd half", "Listo para la 2ª parte", "Prêt pour la seconde période", "Siap untuk babak kedua"], ["Pts", "Pts", "Pts", "Pts", "Poin"], ["Pênaltis: {} x {}", "Penalties: {} x {}", "Penaltis: {} x {}", "Tirs au but : {} x {}", "Adu penalti: {} x {}"], ["Quando os dois estiverem prontos, a partida começa sozinha. No intervalo, os dois ajustam a tática e tocam em Pronto.", "When both are ready, the match starts by itself. At half-time, both adjust tactics and tap Ready.", "Cuando los dos estén listos, el partido empieza solo. En el descanso, los dos ajustan la táctica y tocan Listo.", "Quand les deux sont prêts, le match démarre tout seul. À la mi-temps, les deux ajustent la tactique et touchent Prêt.", "Saat keduanya siap, pertandingan dimulai sendiri. Saat turun minum, keduanya mengatur taktik dan mengetuk Siap."], ["Quartas", "Quarter-finals", "Cuartos", "Quarts de finale", "Perempat final"], ["Quase! {} salva o time na finalização de {}.", "So close! {} saves the team from the shot by {}.", "¡Casi! {} salva al equipo en el remate de {}.", "Presque ! {} sauve l'équipe sur la frappe de {}.", "Nyaris! {} menyelamatkan tim dari tembakan {}."], ["Que golaço de {}!", "What a goal from {}!", "¡Qué golazo de {}!", "Quel but de {} !", "Gol luar biasa dari {}!"], ["Quem entra no lugar de", "Who comes on for", "¿Quién entra en lugar de", "Qui entre à la place de", "Siapa yang masuk menggantikan"], ["Reconectando...", "Reconnecting...", "Reconectando...", "Reconnexion...", "Menghubungkan ulang..."], ["Reforços disponíveis", "Available signings", "Refuerzos disponibles", "Renforts disponibles", "Penguat yang tersedia"], ["Remover foto", "Remove photo", "Quitar foto", "Supprimer la photo", "Hapus foto"], ["Remover fotos deste time (inclui treinador)", "Remove photos of this team (includes manager)", "Quitar fotos de este equipo (incluye entrenador)", "Supprimer les photos de cette équipe (entraîneur inclus)", "Hapus foto tim ini (termasuk pelatih)"], ["Remover jogador", "Remove player", "Quitar jugador", "Retirer le joueur", "Hapus pemain"], ["Reserva", "Bench", "Suplente", "Remplaçant", "Cadangan"], ["Restaurar os times originais? Suas edições serão perdidas.", "Restore the original teams? Your edits will be lost.", "¿Restaurar los equipos originales? Tus ediciones se perderán.", "Restaurer les équipes d'origine ? Vos modifications seront perdues.", "Pulihkan tim asli? Suntingan Anda akan hilang."], ["Restaurar times originais", "Restore original teams", "Restaurar equipos originales", "Restaurer les équipes d'origine", "Pulihkan tim asli"], ["Resultado: {} {} x {} {}", "Result: {} {} x {} {}", "Resultado: {} {} x {} {}", "Résultat : {} {} x {} {}", "Hasil: {} {} x {} {}"], ["Resultados da rodada anterior", "Previous round results", "Resultados de la jornada anterior", "Résultats de la journée précédente", "Hasil pekan sebelumnya"], ["Revisão em andamento", "Review in progress", "Revisión en curso", "Vérification en cours", "Peninjauan sedang berlangsung"], ["Rodada", "Round", "Jornada", "Journée", "Pekan"], ["Rodada simulada.", "Round simulated.", "Jornada simulada.", "Journée simulée.", "Pekan disimulasikan."], ["Rodada {} de {}", "Round {} of {}", "Jornada {} de {}", "Journée {} sur {}", "Pekan {} dari {}"], ["Sai:", "Out:", "Sale:", "Sort :", "Keluar:"], ["Sair da partida? O jogo atual será perdido.", "Leave the match? The current game will be lost.", "¿Salir del partido? El juego actual se perderá.", "Quitter le match ? La partie en cours sera perdue.", "Keluar dari pertandingan? Permainan saat ini akan hilang."], ["Sair da sala", "Leave room", "Salir de la sala", "Quitter la salle", "Keluar dari ruangan"], ["Sala {}", "Room {}", "Sala {}", "Salle {}", "Ruangan {}"], ["Salvar as fotos no aparelho (para jogar sem internet)", "Save photos on the device (to play without internet)", "Guardar las fotos en el dispositivo (para jugar sin internet)", "Enregistrer les photos sur l'appareil (pour jouer sans internet)", "Simpan foto di perangkat (untuk bermain tanpa internet)"], ["Se ele vier de outro clube, esse clube fica com o treinador do seu.", "If he comes from another club, that club gets your club's manager.", "Si viene de otro club, ese club se queda con el entrenador del tuyo.", "S'il vient d'un autre club, ce club récupère l'entraîneur du vôtre.", "Jika ia berasal dari klub lain, klub itu mendapat pelatih klub Anda."], ["Se o link não funcionar, abra a aba \"Equipe\" no FotMob, copie o texto da página e cole aqui.", "If the link doesn't work, open the \"Squad\" tab on FotMob, copy the page text and paste it here.", "Si el enlace no funciona, abre la pestaña \"Plantilla\" en FotMob, copia el texto de la página y pégalo aquí.", "Si le lien ne fonctionne pas, ouvrez l'onglet « Effectif » sur FotMob, copiez le texte de la page et collez-le ici.", "Jika tautan tidak berfungsi, buka tab \"Skuad\" di FotMob, salin teks halaman, dan tempel di sini."], ["Se tudo disser \"Failed to fetch\", o app pode estar sem permissão de INTERNET (confira nas opções do gerador de APK) ou sem conexão. Enquanto isso, use \"Colar texto da página\".", "If everything says \"Failed to fetch\", the app may lack INTERNET permission (check the APK builder options) or have no connection. Meanwhile, use \"Paste page text\".", "Si todo dice \"Failed to fetch\", la app puede no tener permiso de INTERNET (revisa las opciones del generador de APK) o no tener conexión. Mientras tanto, usa \"Pegar texto de la página\".", "Si tout indique « Failed to fetch », l'application n'a peut-être pas la permission INTERNET (vérifiez les options du générateur d'APK) ou n'a pas de connexion. En attendant, utilisez « Coller le texte de la page ».", "Jika semuanya menampilkan \"Failed to fetch\", aplikasi mungkin tidak punya izin INTERNET (periksa opsi pembuat APK) atau tidak ada koneksi. Sementara itu, gunakan \"Tempel teks halaman\"."], ["Seguir sem contratar", "Continue without signing", "Seguir sin fichar", "Continuer sans recruter", "Lanjut tanpa merekrut"], ["Segundo amarelo! {} está fora do jogo.", "Second yellow! {} is out of the game.", "¡Segunda amarilla! {} queda fuera del partido.", "Deuxième jaune ! {} est hors du match.", "Kuning kedua! {} keluar dari pertandingan."], ["Sem jogos", "No matches", "Sin partidos", "Aucun match", "Belum ada pertandingan"], ["Sem mudanças.", "No changes.", "Sin cambios.", "Aucun changement.", "Tidak ada perubahan."], ["Semifinal", "Semi-final", "Semifinal", "Demi-finale", "Semifinal"], ["Servidor de mensagens (compatível com ntfy)", "Message server (ntfy-compatible)", "Servidor de mensajes (compatible con ntfy)", "Serveur de messages (compatible ntfy)", "Server pesan (kompatibel ntfy)"], ["Seu clube entre os participantes.", "Your club among the participants.", "Tu club entre los participantes.", "Votre club parmi les participants.", "Klub Anda di antara para peserta."], ["Seu clube foi eliminado ({}).", "Your club was eliminated ({}).", "Tu club fue eliminado ({}).", "Votre club a été éliminé ({}).", "Klub Anda tersingkir ({})."], ["Seu clube não joga nesta rodada. Os outros jogos acontecem agora.", "Your club doesn't play this round. The other matches are played now.", "Tu club no juega esta jornada. Los demás partidos se juegan ahora.", "Votre club ne joue pas cette journée. Les autres matchs ont lieu maintenant.", "Klub Anda tidak bermain pekan ini. Pertandingan lain berlangsung sekarang."], ["Seu clube. Os outros times são sorteados entre os disponíveis.", "Your club. The other teams are drawn from those available.", "Tu club. Los demás equipos se sortean entre los disponibles.", "Votre club. Les autres équipes sont tirées au sort parmi celles disponibles.", "Klub Anda. Tim lain diundi dari yang tersedia."], ["Seu nome", "Your name", "Tu nombre", "Votre nom", "Nama Anda"], ["Seu nome de técnico", "Your manager name", "Tu nombre de entrenador", "Votre nom d'entraîneur", "Nama pelatih Anda"], ["Sigla", "Short name", "Siglas", "Sigle", "Singkatan"], ["Simulador de futebol com jogo ao vivo. Escolha como quer jogar.", "Football simulator with live matches. Choose how you want to play.", "Simulador de fútbol con partidos en vivo. Elige cómo quieres jugar.", "Simulateur de football avec matchs en direct. Choisissez comment jouer.", "Simulator sepak bola dengan pertandingan langsung. Pilih cara bermain."], ["Simular até o fim", "Simulate to the end", "Simular hasta el final", "Simuler jusqu'à la fin", "Simulasikan sampai akhir"], ["Simular rodada", "Simulate round", "Simular jornada", "Simuler la journée", "Simulasikan pekan"], ["Situação", "Status", "Estado", "Statut", "Status"], ["Sortear confronto", "Random match-up", "Sortear enfrentamiento", "Tirage d'une rencontre", "Acak pertandingan"], ["Sua forma: {}", "Your form: {}", "Tu forma: {}", "Votre forme : {}", "Performa Anda: {}"], ["Substituição feita.", "Substitution made.", "Cambio realizado.", "Remplacement effectué.", "Pergantian dilakukan."], ["Substituição no {}: sai {}, entra {}.", "Substitution at {}: {} off, {} on.", "Cambio en el {}: sale {}, entra {}.", "Remplacement à {} : {} sort, {} entre.", "Pergantian di {}: {} keluar, {} masuk."], ["Substituições de {}: {}/5", "Substitutions for {}: {}/5", "Cambios de {}: {}/5", "Remplacements de {} : {}/5", "Pergantian {}: {}/5"], ["Suspenso", "Suspended", "Sancionado", "Suspendu", "Diskors"], ["São necessários ao menos 12 times para essa competição. Adicione times no Modo Editar.", "At least 12 teams are needed for this competition. Add teams in Edit Mode.", "Se necesitan al menos 12 equipos para esta competición. Añade equipos en el Modo Editar.", "Il faut au moins 12 équipes pour cette compétition. Ajoutez des équipes dans le Mode Édition.", "Dibutuhkan minimal 12 tim untuk kompetisi ini. Tambahkan tim di Mode Edit."], ["Só Brasil", "Brazil only", "Solo Brasil", "Brésil uniquement", "Hanya Brasil"], ["Só Europa", "Europe only", "Solo Europa", "Europe uniquement", "Hanya Eropa"], ["Só o resultado", "Result only", "Solo el resultado", "Résultat seulement", "Hanya hasil"], ["Só os principais (22)", "Main players only (22)", "Solo los principales (22)", "Principaux joueurs seulement (22)", "Hanya pemain utama (22)"], ["Tamanho da liga (mais times = temporada mais longa)", "League size (more teams = longer season)", "Tamaño de la liga (más equipos = temporada más larga)", "Taille du championnat (plus d'équipes = saison plus longue)", "Ukuran liga (lebih banyak tim = musim lebih panjang)"], ["Temporada {} começou!", "Season {} has begun!", "¡La temporada {} ha comenzado!", "La saison {} a commencé !", "Musim {} telah dimulai!"], ["Time", "Team", "Equipo", "Équipe", "Tim"], ["Time titular", "Starting XI", "Once inicial", "Onze de départ", "Susunan pemain inti"], ["Time {}/{} ({}): fotos {}/{}...", "Team {}/{} ({}): photos {}/{}...", "Equipo {}/{} ({}): fotos {}/{}...", "Équipe {}/{} ({}) : photos {}/{}...", "Tim {}/{} ({}): foto {}/{}..."], ["Times no campeonato", "Teams in the championship", "Equipos en el campeonato", "Équipes du championnat", "Tim dalam kompetisi"], ["Titular", "Starter", "Titular", "Titulaire", "Inti"], ["Titular lesionado ou suspenso é trocado automaticamente na partida.", "An injured or suspended starter is replaced automatically in the match.", "Un titular lesionado o sancionado se sustituye automáticamente en el partido.", "Un titulaire blessé ou suspendu est remplacé automatiquement pendant le match.", "Pemain inti yang cedera atau diskors diganti otomatis saat pertandingan."], ["Titulares {}/11 • {}", "Starters {}/11 • {}", "Titulares {}/11 • {}", "Titulaires {}/11 • {}", "Pemain inti {}/11 • {}"], ["Todas as substituições já foram usadas.", "All substitutions have been used.", "Ya se usaron todos los cambios.", "Tous les remplacements ont été utilisés.", "Semua pergantian sudah dipakai."], ["Todos do elenco", "Whole squad", "Toda la plantilla", "Tout l'effectif", "Seluruh skuad"], ["Toque e segure no código para copiar.", "Tap and hold the code to copy.", "Toca y mantén el código para copiar.", "Appuyez longuement sur le code pour le copier.", "Tekan lama kode untuk menyalin."], ["Toque em quem vai sair. A barra mostra o cansaço.", "Tap who is going off. The bar shows fatigue.", "Toca a quien va a salir. La barra muestra el cansancio.", "Touchez celui qui sort. La barre montre la fatigue.", "Ketuk pemain yang keluar. Bilah menunjukkan kelelahan."], ["Toque na foto para enviar a imagem do treinador. Sem foto, aparecem as iniciais.", "Tap the photo to upload the manager's image. Without a photo, initials are shown.", "Toca la foto para subir la imagen del entrenador. Sin foto, aparecen las iniciales.", "Touchez la photo pour envoyer l'image de l'entraîneur. Sans photo, les initiales s'affichent.", "Ketuk foto untuk mengunggah gambar pelatih. Tanpa foto, inisial yang tampil."], ["Toque no círculo para enviar uma foto do jogador. Sem foto, aparecem as iniciais.", "Tap the circle to upload a player's photo. Without a photo, initials are shown.", "Toca el círculo para subir una foto del jugador. Sin foto, aparecen las iniciales.", "Touchez le carré pour envoyer une photo du joueur. Sans photo, les initiales s'affichent.", "Ketuk kotak untuk mengunggah foto pemain. Tanpa foto, inisial yang tampil."], ["Trazer as fotos do FotMob (jogadores e treinador)", "Bring the photos from FotMob (players and manager)", "Traer las fotos de FotMob (jugadores y entrenador)", "Importer les photos de FotMob (joueurs et entraîneur)", "Ambil foto dari FotMob (pemain dan pelatih)"], ["Treinador", "Manager", "Entrenador", "Entraîneur", "Pelatih"], ["Treinador atual do {}: {}", "Current manager of {}: {}", "Entrenador actual del {}: {}", "Entraîneur actuel de {} : {}", "Pelatih saat ini {}: {}"], ["Treinador de referência, ainda não conferido.", "Reference manager, not yet checked.", "Entrenador de referencia, aún sin comprobar.", "Entraîneur de référence, pas encore vérifié.", "Pelatih referensi, belum diperiksa."], ["Treinador novato (nível 68). Ele evolui conforme os resultados.", "Rookie manager (level 68). He improves with the results.", "Entrenador novato (nivel 68). Evoluciona según los resultados.", "Entraîneur débutant (niveau 68). Il progresse selon les résultats.", "Pelatih pemula (level 68). Ia berkembang sesuai hasil."], ["Treinador:", "Manager:", "Entrenador:", "Entraîneur :", "Pelatih:"], ["Treinador: {}", "Manager: {}", "Entrenador: {}", "Entraîneur : {}", "Pelatih: {}"], ["Tática", "Tactics", "Táctica", "Tactique", "Taktik"], ["Téc. {}", "Mgr. {}", "Ent. {}", "Entr. {}", "Pel. {}"], ["Técnico {} (nível {}) • {}Temporada {} • {}", "Manager {} (level {}) • {}Season {} • {}", "Entrenador {} (nivel {}) • {}Temporada {} • {}", "Entraîneur {} (niveau {}) • {}Saison {} • {}", "Pelatih {} (level {}) • {}Musim {} • {}"], ["Use de 1 a 4 atacantes.", "Use 1 to 4 forwards.", "Usa de 1 a 4 delanteros.", "Utilisez de 1 à 4 attaquants.", "Gunakan 1 sampai 4 penyerang."], ["Use de 2 a 5 meio-campistas.", "Use 2 to 5 midfielders.", "Usa de 2 a 5 centrocampistas.", "Utilisez de 2 à 5 milieux.", "Gunakan 2 sampai 5 gelandang."], ["Use de 3 a 5 defensores.", "Use 3 to 5 defenders.", "Usa de 3 a 5 defensas.", "Utilisez de 3 à 5 défenseurs.", "Gunakan 3 sampai 5 bek."], ["VAR ligado (revisa gols e expulsões)", "VAR on (reviews goals and sending-offs)", "VAR activado (revisa goles y expulsiones)", "VAR activée (vérifie buts et expulsions)", "VAR aktif (meninjau gol dan pengusiran)"], ["VAR: revisão do cartão vermelho para {}...", "VAR: reviewing the red card for {}...", "VAR: revisando la tarjeta roja para {}...", "VAR : vérification du carton rouge pour {}...", "VAR: meninjau kartu merah untuk {}..."], ["VAR: revisão do gol de {}. Checando {}...", "VAR: reviewing the goal by {}. Checking {}...", "VAR: revisando el gol de {}. Revisando {}...", "VAR : vérification du but de {}. Contrôle : {}...", "VAR: meninjau gol {}. Memeriksa {}..."], ["VERMELHO CANCELADO", "RED CARD CANCELLED", "ROJA ANULADA", "CARTON ROUGE ANNULÉ", "KARTU MERAH DIBATALKAN"], ["VERMELHO MANTIDO", "RED CARD STANDS", "ROJA CONFIRMADA", "CARTON ROUGE CONFIRMÉ", "KARTU MERAH DIPERTAHANKAN"], ["Vermelhos", "Red cards", "Rojas", "Cartons rouges", "Kartu merah"], ["Vieram menos de 11 jogadores. Tente \"Todos do elenco\" ou confira o link.", "Fewer than 11 players came in. Try \"Whole squad\" or check the link.", "Llegaron menos de 11 jugadores. Prueba \"Toda la plantilla\" o revisa el enlace.", "Moins de 11 joueurs sont arrivés. Essayez « Tout l'effectif » ou vérifiez le lien.", "Kurang dari 11 pemain yang masuk. Coba \"Seluruh skuad\" atau periksa tautannya."], ["Vira cartão amarelo:", "Becomes a yellow card:", "Pasa a tarjeta amarilla:", "Devient un carton jaune :", "Menjadi kartu kuning:"], ["Visitante", "Away", "Visitante", "Extérieur", "Tamu"], ["Você", "You", "Tú", "Vous", "Anda"], ["Você está usando uma escalação manual (aba Elenco). Escolher uma formação aqui volta para a automática.", "You're using a manual lineup (Squad tab). Choosing a formation here goes back to automatic.", "Estás usando una alineación manual (pestaña Plantilla). Elegir una formación aquí vuelve a la automática.", "Vous utilisez une composition manuelle (onglet Effectif). Choisir une formation ici revient à l'automatique.", "Anda memakai susunan manual (tab Skuad). Memilih formasi di sini kembali ke otomatis."], ["Você foi demitido", "You were sacked", "Te han despedido", "Vous avez été limogé", "Anda dipecat"], ["Você terminou em", "You finished", "Terminaste en", "Vous avez terminé", "Anda finis di"], ["Voltar", "Back", "Volver", "Retour", "Kembali"], ["Voltar ao menu", "Back to menu", "Volver al menú", "Retour au menu", "Kembali ke menu"], ["Voltar para a escalação automática", "Back to automatic lineup", "Volver a la alineación automática", "Retour à la composition automatique", "Kembali ke susunan otomatis"], ["a posição do atacante", "the forward's position", "la posición del delantero", "la position de l'attaquant", "posisi penyerang"], ["atacante em posição irregular", "forward in an illegal position", "delantero en posición ilegal", "attaquant en position irrégulière", "penyerang dalam posisi tidak sah"], ["falta do atacante antes do gol", "foul by the attacker before the goal", "falta del atacante antes del gol", "faute de l'attaquant avant le but", "pelanggaran penyerang sebelum gol"], ["impedimento na origem da jogada", "offside at the start of the play", "fuera de juego en el origen de la jugada", "hors-jeu à l'origine de l'action", "offside di awal serangan"], ["lance sem intensidade para expulsão", "challenge without enough force for a sending-off", "jugada sin intensidad para expulsión", "contact sans intensité suffisante pour une expulsion", "benturan tanpa intensitas cukup untuk pengusiran"], ["jogada violenta", "violent conduct", "juego violento", "jeu violent", "permainan kasar"], ["o lance", "the play", "la jugada", "l'action", "kejadian itu"], ["toque de mão na construção do lance", "handball in the build-up", "mano en la construcción de la jugada", "main dans la construction de l'action", "handball dalam proses serangan"], ["um possível impedimento", "a possible offside", "un posible fuera de juego", "un possible hors-jeu", "kemungkinan offside"], ["um possível toque de mão", "a possible handball", "una posible mano", "une possible main", "kemungkinan handball"], ["uma possível falta no ataque", "a possible foul in attack", "una posible falta en ataque", "une possible faute en attaque", "kemungkinan pelanggaran dalam serangan"], ["{} (você)", "{} (you)", "{} (tú)", "{} (vous)", "{} (Anda)"], ["{} ({} times)", "{} ({} teams)", "{} ({} equipos)", "{} ({} équipes)", "{} ({} tim)"], ["{} ainda são só links e não entraram no arquivo (baixe-as antes de exportar).", "{} are still just links and were not included in the file (download them before exporting).", "{} siguen siendo solo enlaces y no entraron en el archivo (descárgalas antes de exportar).", "{} ne sont encore que des liens et ne sont pas dans le fichier (téléchargez-les avant d'exporter).", "{} masih berupa tautan dan tidak masuk ke file (unduh dulu sebelum mengekspor)."], ["{} aparece livre e finaliza para o fundo do gol!", "{} appears free and fires into the back of the net!", "¡{} aparece libre y remata al fondo de la red!", "{} apparaît seul et frappe au fond des filets !", "{} muncul bebas dan menembak ke dalam gawang!"], ["{} atualizado: {} jogadores e treinador {}.{}", "{} updated: {} players and manager {}.{}", "{} actualizado: {} jugadores y entrenador {}.{}", "{} mis à jour : {} joueurs et entraîneur {}.{}", "{} diperbarui: {} pemain dan pelatih {}.{}"], ["{} bate cruzado, mas {} espalma!", "{} shoots across goal, but {} palms it away!", "¡{} dispara cruzado, pero {} la desvía!", "{} frappe croisé, mais {} détourne !", "{} menembak silang, tetapi {} menepisnya!"], ["{} chuta para fora.", "{} shoots wide.", "{} dispara fuera.", "{} tire à côté.", "{} menembak melebar."], ["{} contratado!", "{} signed!", "¡{} fichado!", "{} recruté !", "{} direkrut!"], ["{} criado: {} jogadores. Ajuste sigla e cores.{}", "{} created: {} players. Adjust short name and colours.{}", "{} creado: {} jugadores. Ajusta siglas y colores.{}", "{} créé : {} joueurs. Ajustez le sigle et les couleurs.{}", "{} dibuat: {} pemain. Atur singkatan dan warna.{}"], ["{} desvia de cabeça e é gol!", "{} glances it in with a header, goal!", "¡{} desvía de cabeza y es gol!", "{} dévie de la tête et c'est but !", "{} menyundul masuk, gol!"], ["{} faz grande defesa no chute de {}!", "{} makes a great save from the shot by {}!", "¡{} hace una gran parada en el remate de {}!", "{} fait un grand arrêt sur la frappe de {} !", "{} melakukan penyelamatan hebat atas tembakan {}!"], ["{} finaliza e a bola passa raspando a trave.", "{} shoots and the ball just grazes the post.", "{} remata y el balón pasa rozando el poste.", "{} frappe et le ballon frôle le poteau.", "{} menembak dan bola menyerempet tiang."], ["{} fotos aplicadas.", "{} photos applied.", "{} fotos aplicadas.", "{} photos appliquées.", "{} foto diterapkan."], ["{} fotos exportadas.", "{} photos exported.", "{} fotos exportadas.", "{} photos exportées.", "{} foto diekspor."], ["{} isola a bola por cima do gol.", "{} blasts the ball over the bar.", "{} manda el balón por encima del larguero.", "{} envoie le ballon au-dessus de la barre.", "{} melambungkan bola di atas mistar."], ["{} muda a postura para {}.", "{} changes stance to {}.", "{} cambia la postura a {}.", "{} change de posture pour {}.", "{} mengubah sikap menjadi {}."], ["{} tenta de longe, a defesa desvia para escanteio.", "{} tries from distance, the defence deflects it for a corner.", "{} prueba de lejos, la defensa desvía a córner.", "{} tente de loin, la défense dévie en corner.", "{} mencoba dari jauh, pertahanan menepis jadi tendangan sudut."], ["{} times importados.", "{} teams imported.", "{} equipos importados.", "{} équipes importées.", "{} tim diimpor."], ["{} times • {} rodadas", "{} teams • {} rounds", "{} equipos • {} jornadas", "{} équipes • {} journées", "{} tim • {} pekan"], ["{} volta com postura {}.", "{} returns with a {} stance.", "{} vuelve con postura {}.", "{} revient avec une posture {}.", "{} kembali dengan sikap {}."], ["{} • Ida", "{} • 1st leg", "{} • Ida", "{} • Aller", "{} • Leg pertama"], ["{} • Overall {} contra {}", "{} • Overall {} vs {}", "{} • Nivel {} contra {}", "{} • Niveau {} contre {}", "{} • Overall {} lawan {}"], ["{} • Volta", "{} • 2nd leg", "{} • Vuelta", "{} • Retour", "{} • Leg kedua"], ["{} • nível {} • {} • {}", "{} • level {} • {} • {}", "{} • nivel {} • {} • {}", "{} • niveau {} • {} • {}", "{} • level {} • {} • {}"], ["{} • {} (nível {})", "{} • {} (level {})", "{} • {} (nivel {})", "{} • {} (niveau {})", "{} • {} (level {})"], ["{} • {}Temporada {}", "{} • {}Season {}", "{} • {}Temporada {}", "{} • {}Saison {}", "{} • {}Musim {}"], ["{}º lugar", "{}th place", "{}º lugar", "{}e place", "peringkat {}"], ["{}º na fase de liga", "{}th in the league phase", "{}º en la fase de liga", "{}e de la phase de ligue", "peringkat {} di fase liga"], ["É GOL! {} não perdoa!", "IT'S A GOAL! {} doesn't forgive!", "¡ES GOL! ¡{} no perdona!", "BUT ! {} ne pardonne pas !", "GOL! {} tidak memberi ampun!"], ["É preciso exatamente 1 goleiro.", "You need exactly 1 goalkeeper.", "Se necesita exactamente 1 portero.", "Il faut exactement 1 gardien.", "Harus tepat 1 kiper."], ["É preciso manter ao menos 2 times.", "At least 2 teams must be kept.", "Hay que mantener al menos 2 equipos.", "Il faut garder au moins 2 équipes.", "Minimal 2 tim harus dipertahankan."], ["Ótima campanha. A diretoria aprovou.", "A great campaign. The board approved.", "Gran campaña. La directiva aprobó.", "Une belle campagne. La direction a approuvé.", "Musim yang bagus. Manajemen setuju."], ["Último amistoso:", "Last friendly:", "Último amistoso:", "Dernier match amical :", "Laga persahabatan terakhir:"], ["• próxima", "• next", "• próxima", "• prochaine", "• berikutnya"], ["‹ Menu", "‹ Menu", "‹ Menú", "‹ Menu", "‹ Menu"], ["🎬 Animações: não", "🎬 Animations: off", "🎬 Animaciones: no", "🎬 Animations : non", "🎬 Animasi: mati"], ["🎬 Animações: sim", "🎬 Animations: on", "🎬 Animaciones: sí", "🎬 Animations : oui", "🎬 Animasi: nyala"], ["🔁 Substituições", "🔁 Substitutions", "🔁 Cambios", "🔁 Remplacements", "🔁 Pergantian"], ["Começar carreira ({} times)", "Start career ({} teams)", "Empezar carrera ({} equipos)", "Commencer la carrière ({} équipes)", "Mulai karier ({} tim)"], ["Começar {} ({} times)", "Start {} ({} teams)", "Empezar {} ({} equipos)", "Commencer {} ({} équipes)", "Mulai {} ({} tim)"], ["Manager Mode — Simulador de Futebol", "Manager Mode — Football Simulator", "Manager Mode — Simulador de Fútbol", "Manager Mode — Simulateur de football", "Manager Mode — Simulator Sepak Bola"], ["Manager Mode", "Manager Mode", "Manager Mode", "Manager Mode", "Manager Mode"], ["Simulador de Futebol", "Football Simulator", "Simulador de Fútbol", "Simulateur de football", "Simulator Sepak Bola"], ["Idioma", "Language", "Idioma", "Langue", "Bahasa"], ["Escolha o idioma do jogo.", "Choose the game language.", "Elige el idioma del juego.", "Choisissez la langue du jeu.", "Pilih bahasa permainan."], ["Treinador atual do {}:", "Current manager of {}:", "Entrenador actual del {}:", "Entraîneur actuel de {} :", "Pelatih saat ini {}:"], ["Sai: {} ({})", "Out: {} ({})", "Sale: {} ({})", "Sort : {} ({})", "Keluar: {} ({})"], ["Rodada {}", "Round {}", "Jornada {}", "Journée {}", "Pekan {}"], ["{} • próxima", "{} • next", "{} • próxima", "{} • prochaine", "{} • berikutnya"], ["Escolher foto de {}", "Choose photo of {}", "Elegir foto de {}", "Choisir la photo de {}", "Pilih foto {}"], ["Fim da temporada", "End of season", "Fin de la temporada", "Fin de la saison", "Akhir musim"], ["Escolha o idioma do jogo", "Choose the game language", "Elige el idioma del juego", "Choisissez la langue du jeu", "Pilih bahasa permainan"], ["Time {}/{}", "Team {}/{}", "Equipo {}/{}", "Équipe {}/{}", "Tim {}/{}"], ["Champions League", "Champions League", "Champions League", "Ligue des champions", "Liga Champions"], ["Todos", "All", "Todos", "Tous", "Semua"], ["Meu clube", "My club", "Mi club", "Mon club", "Klub saya"], ["Ainda não há gols do seu clube.", "Your club has no goals yet.", "Tu club aún no tiene goles.", "Votre club n'a pas encore marqué.", "Klub Anda belum mencetak gol."], ["Artilheiro", "Top scorer", "Máximo goleador", "Meilleur buteur", "Pencetak gol terbanyak"], ["{} gols", "{} goals", "{} goles", "{} buts", "{} gol"], ["{} gol", "{} goal", "{} gol", "{} but", "{} gol"], ["{} volta de empréstimo para {}.", "{} returns from loan to {}.", "{} vuelve de su cesión a {}.", "{} revient de prêt à {}.", "{} kembali dari pinjaman ke {}."], ["Janela de transferências aberta.", "Transfer window open.", "Mercado de fichajes abierto.", "Mercato des transferts ouvert.", "Bursa transfer dibuka."], ["Receitas da temporada: {}.", "Season revenue: {}.", "Ingresos de la temporada: {}.", "Revenus de la saison : {}.", "Pendapatan musim: {}."], ["Jogador indisponível.", "Player unavailable.", "Jugador no disponible.", "Joueur indisponible.", "Pemain tidak tersedia."], ["Jogador emprestado: não pode ser vendido agora.", "Player on loan: he can't be sold now.", "Jugador cedido: no se puede vender ahora.", "Joueur prêté : il ne peut pas être vendu maintenant.", "Pemain dipinjamkan: tidak bisa dijual sekarang."], ["Seu elenco está cheio (máx. 32).", "Your squad is full (max. 32).", "Tu plantilla está llena (máx. 32).", "Votre effectif est complet (max. 32).", "Skuad Anda penuh (maks. 32)."], ["Digite um valor para a proposta.", "Enter an amount for the offer.", "Escribe una cantidad para la oferta.", "Saisissez un montant pour l'offre.", "Masukkan nominal untuk tawaran."], ["Orçamento insuficiente.", "Insufficient budget.", "Presupuesto insuficiente.", "Budget insuffisant.", "Anggaran tidak cukup."], ["O jogador {} recusou os termos pessoais.", "{} rejected the personal terms.", "{} rechazó las condiciones personales.", "{} a refusé les conditions personnelles.", "{} menolak persyaratan pribadi."], ["Você contratou {} ({}) por {}.", "You signed {} ({}) for {}.", "Has fichado a {} ({}) por {}.", "Vous avez recruté {} ({}) pour {}.", "Anda merekrut {} ({}) seharga {}."], ["Proposta aceita! {} é seu novo jogador.", "Offer accepted! {} is your new player.", "¡Oferta aceptada! {} es tu nuevo jugador.", "Offre acceptée ! {} est votre nouveau joueur.", "Tawaran diterima! {} adalah pemain baru Anda."], ["Contraproposta: o clube pede {} por {}.", "Counter-offer: the club asks {} for {}.", "Contraoferta: el club pide {} por {}.", "Contre-offre : le club demande {} pour {}.", "Tawaran balik: klub meminta {} untuk {}."], ["Proposta recusada. Está muito abaixo do valor.", "Offer rejected. It's far below the value.", "Oferta rechazada. Está muy por debajo del valor.", "Offre refusée. Elle est très en dessous de la valeur.", "Tawaran ditolak. Jauh di bawah nilainya."], ["O clube não empresta titulares importantes.", "The club doesn't loan out key starters.", "El club no cede titulares importantes.", "Le club ne prête pas ses titulaires importants.", "Klub tidak meminjamkan pemain inti penting."], ["Você contratou {} por empréstimo.", "You signed {} on loan.", "Has fichado a {} cedido.", "Vous avez recruté {} en prêt.", "Anda merekrut {} dengan status pinjaman."], ["Empréstimo aceito! {} joga com você até o fim da próxima temporada (taxa {}).", "Loan accepted! {} plays for you until the end of next season (fee {}).", "¡Cesión aceptada! {} juega contigo hasta el final de la próxima temporada (tasa {}).", "Prêt accepté ! {} joue avec vous jusqu'à la fin de la saison prochaine (frais {}).", "Pinjaman diterima! {} bermain untuk Anda sampai akhir musim depan (biaya {})."], ["Proposta de empréstimo de {} por {}.", "Loan offer from {} for {}.", "Oferta de cesión de {} por {}.", "Offre de prêt de {} pour {}.", "Tawaran pinjaman dari {} untuk {}."], ["Proposta de {} por {}: {}.", "Offer from {} for {}: {}.", "Oferta de {} por {}: {}.", "Offre de {} pour {} : {}.", "Tawaran dari {} untuk {}: {}."], ["Oficial: {} vai de {} para {} por empréstimo.", "Official: {} goes from {} to {} on loan.", "Oficial: {} pasa de {} a {} cedido.", "Officiel : {} passe de {} à {} en prêt.", "Resmi: {} pindah dari {} ke {} dengan status pinjaman."], ["Oficial: {} vai de {} para {} por {}.", "Official: {} goes from {} to {} for {}.", "Oficial: {} pasa de {} a {} por {}.", "Officiel : {} passe de {} à {} pour {}.", "Resmi: {} pindah dari {} ke {} seharga {}."], ["Rumor: {} tem interesse em {}.", "Rumour: {} are interested in {}.", "Rumor: {} tiene interés en {}.", "Rumeur : {} s'intéresse à {}.", "Rumor: {} tertarik pada {}."], ["Janela encerrada.", "Window closed.", "Mercado cerrado.", "Mercato fermé.", "Bursa ditutup."], ["Proposta expirada.", "Offer expired.", "Oferta caducada.", "Offre expirée.", "Tawaran kedaluwarsa."], ["Vender deixaria seu elenco incompleto (mínimo de 18 jogadores e 2 goleiros).", "Selling would leave your squad incomplete (minimum 18 players and 2 goalkeepers).", "Vender dejaría tu plantilla incompleta (mínimo 18 jugadores y 2 porteros).", "Vendre laisserait votre effectif incomplet (minimum 18 joueurs et 2 gardiens).", "Menjual akan membuat skuad Anda tidak lengkap (minimal 18 pemain dan 2 kiper)."], ["O clube não tem vaga no elenco.", "The club has no room in its squad.", "El club no tiene hueco en la plantilla.", "Le club n'a plus de place dans son effectif.", "Klub tidak punya tempat di skuadnya."], ["Você emprestou {} para {}.", "You loaned {} to {}.", "Has cedido a {} a {}.", "Vous avez prêté {} à {}.", "Anda meminjamkan {} ke {}."], ["Você vendeu {} para {} por {}.", "You sold {} to {} for {}.", "Has vendido a {} al {} por {}.", "Vous avez vendu {} à {} pour {}.", "Anda menjual {} ke {} seharga {}."], ["Negócio fechado: {}.", "Deal done: {}.", "Trato cerrado: {}.", "Affaire conclue : {}.", "Kesepakatan selesai: {}."], ["Nenhum jogador encontrado.", "No players found.", "No se encontraron jugadores.", "Aucun joueur trouvé.", "Tidak ada pemain ditemukan."], ["Mostrar mais", "Show more", "Mostrar más", "Afficher plus", "Tampilkan lagi"], ["Resumo", "Summary", "Resumen", "Résumé", "Ringkasan"], ["Mercado", "Market", "Mercado", "Marché", "Pasar"], ["Meu elenco", "My squad", "Mi plantilla", "Mon effectif", "Skuad saya"], ["Propostas", "Offers", "Ofertas", "Offres", "Tawaran"], ["Notícias", "News", "Noticias", "Actualités", "Berita"], ["Emprestado", "On loan", "Cedido", "Prêté", "Dipinjamkan"], ["A janela está encerrada.", "The window is closed.", "El mercado está cerrado.", "Le mercato est fermé.", "Bursa sudah ditutup."], ["⭐ Remover dos observados", "⭐ Remove from watchlist", "⭐ Quitar de observados", "⭐ Retirer des suivis", "⭐ Hapus dari pantauan"], ["⭐ Observar", "⭐ Watch", "⭐ Observar", "⭐ Suivre", "⭐ Pantau"], ["Sua proposta (milhões de €)", "Your offer (millions of €)", "Tu oferta (millones de €)", "Votre offre (millions d'€)", "Tawaran Anda (juta €)"], ["Fazer proposta", "Make an offer", "Hacer oferta", "Faire une offre", "Ajukan tawaran"], ["Pedir por empréstimo", "Ask for a loan", "Pedir cedido", "Demander en prêt", "Minta pinjaman"], ["• {} • Overall {}", "• {} • Overall {}", "• {} • Nivel {}", "• {} • Niveau {}", "• {} • Overall {}"], ["Valor de mercado:", "Market value:", "Valor de mercado:", "Valeur marchande :", "Nilai pasar:"], ["Pesquisar jogador ou clube...", "Search player or club...", "Buscar jugador o club...", "Rechercher un joueur ou un club...", "Cari pemain atau klub..."], ["Maior overall", "Highest overall", "Mayor nivel", "Niveau le plus élevé", "Overall tertinggi"], ["Maior valor", "Highest value", "Mayor valor", "Valeur la plus élevée", "Nilai tertinggi"], ["Menor valor", "Lowest value", "Menor valor", "Valeur la plus basse", "Nilai terendah"], ["À venda por {}", "For sale at {}", "A la venta por {}", "En vente à {}", "Dijual seharga {}"], ["Emprestado de {}", "On loan from {}", "Cedido por {}", "Prêté par {}", "Dipinjam dari {}"], ["Jogador emprestado ao seu clube: ele volta ao dono no fim da temporada.", "Player on loan to your club: he returns to his owner at the end of the season.", "Jugador cedido a tu club: vuelve a su dueño al final de la temporada.", "Joueur prêté à votre club : il retourne chez son propriétaire à la fin de la saison.", "Pemain dipinjam oleh klub Anda: ia kembali ke pemiliknya di akhir musim."], ["Tirar da lista de venda", "Remove from sale list", "Quitar de la lista de venta", "Retirer de la liste de vente", "Hapus dari daftar jual"], ["Colocar à venda", "Put up for sale", "Poner a la venta", "Mettre en vente", "Jual pemain"], ["Oferecer por empréstimo", "Offer on loan", "Ofrecer cedido", "Proposer en prêt", "Tawarkan pinjaman"], ["Escolha o clube:", "Choose the club:", "Elige el club:", "Choisissez le club :", "Pilih klub:"], ["{} • Overall {}", "{} • Overall {}", "{} • Nivel {}", "{} • Niveau {}", "{} • Overall {}"], ["Toque em um jogador para vender ou emprestar.", "Tap a player to sell or loan him out.", "Toca a un jugador para venderlo o cederlo.", "Touchez un joueur pour le vendre ou le prêter.", "Ketuk pemain untuk menjual atau meminjamkan."], ["À venda", "For sale", "En venta", "En vente", "Dijual"], ["Proposta de empréstimo", "Loan offer", "Oferta de cesión", "Offre de prêt", "Tawaran pinjaman"], ["Proposta de compra", "Purchase offer", "Oferta de compra", "Offre d'achat", "Tawaran beli"], ["Aceitar", "Accept", "Aceptar", "Accepter", "Terima"], ["Recusar", "Decline", "Rechazar", "Refuser", "Tolak"], ["Dia {}", "Day {}", "Día {}", "Jour {}", "Hari {}"], ["Nenhuma proposta no momento. Coloque jogadores à venda para receber ofertas.", "No offers right now. Put players up for sale to receive offers.", "Ninguna oferta por ahora. Pon jugadores a la venta para recibir ofertas.", "Aucune offre pour le moment. Mettez des joueurs en vente pour en recevoir.", "Belum ada tawaran. Jual pemain untuk menerima tawaran."], ["Nenhum clube sondou seus jogadores ainda.", "No club has scouted your players yet.", "Ningún club ha sondeado a tus jugadores todavía.", "Aucun club n'a encore sondé vos joueurs.", "Belum ada klub yang mengincar pemain Anda."], ["Propostas recebidas", "Offers received", "Ofertas recibidas", "Offres reçues", "Tawaran diterima"], ["Possíveis interesses", "Possible interest", "Posibles intereses", "Intérêts possibles", "Kemungkinan peminat"], ["Sem notícias.", "No news.", "Sin noticias.", "Aucune actualité.", "Tidak ada berita."], ["Orçamento: {}", "Budget: {}", "Presupuesto: {}", "Budget : {}", "Anggaran: {}"], ["Receitas da temporada: {} • Elenco: {} jogadores", "Season revenue: {} • Squad: {} players", "Ingresos de la temporada: {} • Plantilla: {} jugadores", "Revenus de la saison : {} • Effectif : {} joueurs", "Pendapatan musim: {} • Skuad: {} pemain"], ["À venda:", "For sale:", "En venta:", "En vente :", "Dijual:"], ["• Propostas:", "• Offers:", "• Ofertas:", "• Offres :", "• Tawaran:"], ["• Observados:", "• Watched:", "• Observados:", "• Suivis :", "• Dipantau:"], ["Use Mercado para comprar ou pedir jogadores por empréstimo, Meu elenco para vender, e avance os dias para receber propostas e ver os negócios dos outros clubes.", "Use Market to buy players or ask for loans, My squad to sell, and advance the days to receive offers and see other clubs' deals.", "Usa Mercado para comprar o pedir jugadores cedidos, Mi plantilla para vender, y avanza los días para recibir ofertas y ver los fichajes de otros clubes.", "Utilisez Marché pour acheter ou demander des prêts, Mon effectif pour vendre, et faites avancer les jours pour recevoir des offres et voir les transferts des autres clubs.", "Gunakan Pasar untuk membeli atau meminta pemain pinjaman, Skuad saya untuk menjual, dan majukan hari untuk menerima tawaran serta melihat transaksi klub lain."], ["encerrada", "closed", "cerrado", "fermé", "ditutup"], ["Avançar 1 dia", "Advance 1 day", "Avanzar 1 día", "Avancer d'1 jour", "Maju 1 hari"], ["Avançar 5 dias", "Advance 5 days", "Avanzar 5 días", "Avancer de 5 jours", "Maju 5 hari"], ["Janela de transferências", "Transfer window", "Mercado de fichajes", "Mercato des transferts", "Bursa transfer"], ["Dia {} de {}{}", "Day {} of {}{}", "Día {} de {}{}", "Jour {} sur {}{}", "Hari {} dari {}{}"], ["orçamento", "budget", "presupuesto", "budget", "anggaran"], ["Encerrar janela e começar a temporada {}", "Close the window and start season {}", "Cerrar el mercado y empezar la temporada {}", "Fermer le mercato et commencer la saison {}", "Tutup bursa dan mulai musim {}"], ["Encerrar a janela? Os negócios pendentes serão cancelados.", "Close the window? Pending deals will be cancelled.", "¿Cerrar el mercado? Los tratos pendientes se cancelarán.", "Fermer le mercato ? Les affaires en cours seront annulées.", "Tutup bursa? Kesepakatan yang tertunda akan dibatalkan."], ["{} foi colocado à venda. Avance os dias para receber propostas.", "{} was put up for sale. Advance the days to receive offers.", "{} se puso a la venta. Avanza los días para recibir ofertas.", "{} a été mis en vente. Faites avancer les jours pour recevoir des offres.", "{} dijual. Majukan hari untuk menerima tawaran."], ["Emprestar deixaria seu elenco incompleto (mínimo de 18 jogadores e 2 goleiros).", "Loaning out would leave your squad incomplete (minimum 18 players and 2 goalkeepers).", "Ceder dejaría tu plantilla incompleta (mínimo 18 jugadores y 2 porteros).", "Prêter laisserait votre effectif incomplet (minimum 18 joueurs et 2 gardiens).", "Meminjamkan akan membuat skuad Anda tidak lengkap (minimal 18 pemain dan 2 kiper)."], ["{} emprestado para {}.", "{} loaned to {}.", "{} cedido a {}.", "{} prêté à {}.", "{} dipinjamkan ke {}."], ["Pesquisar", "Search", "Buscar", "Rechercher", "Cari"], ["Ordenar", "Sort", "Ordenar", "Trier", "Urutkan"]];
const SHORT_TR = {
  en: { J: 'P', V: 'W', E: 'D', D: 'L', GP: 'GF', GC: 'GA', SG: 'GD', Pts: 'Pts', Ovr: 'Ovr', Gols: 'Goals' },
  es: { J: 'J', V: 'G', E: 'E', D: 'P', GP: 'GF', GC: 'GC', SG: 'DG', Pts: 'Pts', Ovr: 'Niv', Gols: 'Goles' },
  fr: { J: 'J', V: 'V', E: 'N', D: 'D', GP: 'BP', GC: 'BC', SG: 'DB', Pts: 'Pts', Ovr: 'Niv', Gols: 'Buts' },
  id: { J: 'Mn', V: 'M', E: 'S', D: 'K', GP: 'GM', GC: 'GK', SG: 'SG', Pts: 'Poin', Ovr: 'Ovr', Gols: 'Gol' }
};
const POS_LABELS = { pt: { GK: 'GOL', DEF: 'ZAG', MID: 'MEI', ATT: 'ATA' }, en: { GK: 'GK', DEF: 'DEF', MID: 'MID', ATT: 'FWD' }, es: { GK: 'POR', DEF: 'DEF', MID: 'MED', ATT: 'DEL' }, fr: { GK: 'GAR', DEF: 'DEF', MID: 'MIL', ATT: 'ATT' }, id: { GK: 'KIP', DEF: 'BEK', MID: 'GEL', ATT: 'PEN' } };
const POS_LABEL = new Proxy({}, { get: (_, k) => (POS_LABELS[LANG] || POS_LABELS.pt)[k] });

const I18 = { tables: {}, orig: new WeakMap(), last: new WeakMap(), aorig: new WeakMap(), titleOrig: document.title, obs: null };
const I18_ATTRS = ['placeholder', 'title', 'aria-label', 'label', 'alt'];
const I18_SKIP = '.badge, .avatar, .sq-name, .sub-name, .tn, .bigcode, input, textarea, script, style, canvas';

function i18Build(lang) {
  const col = I18_COL[lang] || 1, exact = new Map(), pats = [];
  const add = (src, dst) => {
    if (src.includes('{}')) {
      const lit = src.replace(/\{\}/g, '').length;
      const re = new RegExp('^' + src.split('{}').map(x => x.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{/g, '\\{').replace(/\}/g, '\\}')).join('((?:(?![.!?…]\\s)[\\s\\S])*?)') + '$', 's');
      pats.push({ re, dst, lit });
    } else exact.set(src, dst);
  };
  I18N_DATA.forEach(row => {
    const src = row[0], dst = row[col];
    add(src, dst);
    // variantes sem o {} das pontas (o texto de um nó de DOM não inclui o HTML vizinho)
    const s2 = src.replace(/^\{\}\s*|\s*\{\}$/g, ''), d2 = dst.replace(/^\{\}\s*|\s*\{\}$/g, '');
    if (s2 !== src && s2.trim() && !s2.includes('{}')) add(s2, d2);
  });
  pats.sort((a, b) => b.lit - a.lit);
  return { exact, pats };
}
function i18Table() { return I18.tables[LANG] || (I18.tables[LANG] = i18Build(LANG)); }
function i18Ord(txt) {
  return LANG !== 'en' ? txt : txt.replace(/\b(\d+)th\b/g, (_, n) => { const k = +n, t = k % 100; return n + (t >= 11 && t <= 13 ? 'th' : k % 10 === 1 ? 'st' : k % 10 === 2 ? 'nd' : k % 10 === 3 ? 'rd' : 'th'); });
}
function i18Cap(c) {
  const m = c.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!m[2]) return c;
  const r = i18Core(m[2], 0);
  if (r !== null) return m[1] + r + m[3];
  if (m[2].includes(' • ')) {
    const parts = m[2].split(' • '), tr = parts.map(p => { const x = p.trim() ? i18Core(p.trim(), 0) : null; return x === null ? p : x; });
    return m[1] + tr.join(' • ') + m[3];
  }
  return c;
}
function i18Core(core, depth) {
  if (depth > 4) return null;
  const T = i18Table();
  let r = T.exact.get(core);
  if (r !== undefined) return r;
  for (const p of T.pats) {
    const m = p.re.exec(core);
    if (m) { let i = 1; return p.dst.replace(/\{\}/g, () => i18Cap(m[i++] || '')); }
  }
  const cap = core.charAt(0).toUpperCase() + core.slice(1);
  if (cap !== core) { const r2 = T.exact.get(cap); if (r2 !== undefined) return r2.charAt(0).toLowerCase() + r2.slice(1); }
  return null;
}
function i18Text(s, parent) {
  if (LANG === 'pt' || typeof s !== 'string') return s;
  const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const lead = m[1], core = m[2], trail = m[3];
  if (!core) return s;
  if (core.length <= 3 || /^[A-Z]{2,3}$/.test(core)) {
    if (parent && parent.closest && parent.closest('th, .sq-head, .form')) { const t = (SHORT_TR[LANG] || {})[core]; return t ? lead + t + trail : s; }
    if (core.length <= 3) return s;
  }
  let out = i18Table().exact.get(core);
  if (out === undefined) out = null;
  const pm = core.match(/^([^\p{L}\p{N}]*)([\s\S]*)$/u);
  const pre = pm[1], rest = pm[2];
  if (out === null && rest && rest !== core) { const r2 = i18Core(rest, 0); if (r2 !== null) out = pre + r2; }
  if (out === null) out = i18Core(core, 0);
  if (out === null && rest) {
    {
      const sents = rest.split(/(?<=[.!?…])\s+/);
      const res = []; let i = 0, any = false;
      while (i < sents.length) {
        let done = false;
        for (let j = sents.length; j > i; j--) {
          const r3 = i18Core(sents.slice(i, j).join(' '), 0);
          if (r3 !== null) { res.push(r3); i = j; done = true; any = true; break; }
        }
        if (!done) { res.push(sents[i]); i++; }
      }
      if (any) out = pre + res.join(' ');
    }
  }
  return out === null ? s : lead + i18Ord(out) + trail;
}

function i18Node(node) {
  if (LANG === 'pt') return;
  const par = node.parentElement;
  if (!par || (par.closest && par.closest(I18_SKIP))) return;
  const cur = node.nodeValue;
  if (I18.last.get(node) === cur) return;
  const out = i18Text(cur, par);
  if (out !== cur) { I18.orig.set(node, cur); I18.last.set(node, out); node.nodeValue = out; }
  else { I18.orig.delete(node); I18.last.delete(node); }
}
function i18Attr(el, a) {
  if (LANG === 'pt' || !el.getAttribute) return;
  const cur = el.getAttribute(a);
  if (!cur) return;
  let rec = I18.aorig.get(el);
  if (rec && rec[a] && rec[a].out === cur) return;
  const out = i18Text(cur, el);
  if (out !== cur) { if (!rec) { rec = {}; I18.aorig.set(el, rec); } rec[a] = { pt: cur, out }; el.setAttribute(a, out); }
}
function i18Tree(root) {
  if (LANG === 'pt' || !root) return;
  if (root.nodeType === 3) { i18Node(root); return; }
  if (root.nodeType !== 1) return;
  if (root.closest && root.closest(I18_SKIP)) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n; const nodes = [];
  while ((n = w.nextNode())) nodes.push(n);
  nodes.forEach(i18Node);
  const els = [root, ...root.querySelectorAll('[placeholder],[title],[aria-label],[label],[alt]')];
  els.forEach(el => I18_ATTRS.forEach(a => { if (el.hasAttribute && el.hasAttribute(a)) i18Attr(el, a); }));
}
function i18Restore() {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n; const nodes = [];
  while ((n = w.nextNode())) nodes.push(n);
  nodes.forEach(nd => { if (I18.last.has(nd) && I18.last.get(nd) === nd.nodeValue) nd.nodeValue = I18.orig.get(nd); I18.orig.delete(nd); I18.last.delete(nd); });
  document.querySelectorAll('[placeholder],[title],[aria-label],[label],[alt]').forEach(el => {
    const rec = I18.aorig.get(el);
    if (rec) Object.keys(rec).forEach(a => { if (el.getAttribute(a) === rec[a].out) el.setAttribute(a, rec[a].pt); });
    I18.aorig.delete(el);
  });
  document.title = I18.titleOrig;
}
function i18Start() {
  if (I18.obs || typeof MutationObserver === 'undefined') return;
  I18.obs = new MutationObserver(muts => {
    if (LANG === 'pt') return;
    muts.forEach(m => {
      if (m.type === 'childList') m.addedNodes.forEach(n => i18Tree(n));
      else if (m.type === 'characterData') i18Node(m.target);
      else if (m.type === 'attributes') i18Attr(m.target, m.attributeName);
    });
  });
  I18.obs.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: I18_ATTRS });
}
const _confirm = window.confirm ? window.confirm.bind(window) : null;
window.confirm = msg => (_confirm ? _confirm(i18Text(String(msg), null)) : true);

function setLang(l) {
  if (!LANGS[l]) return;
  i18Restore();
  LANG = l;
  store.set('mm_lang', l);
  document.documentElement.lang = HTML_LANG[l];
  if (typeof renderCurrent === 'function') renderCurrent();
  if (l !== 'pt') { document.title = i18Text(I18.titleOrig, null); i18Tree(document.body); }
  const b = document.getElementById('btn-lang');
  if (b) b.textContent = '🌐 ' + l.toUpperCase();
}

/* ---------- Constantes de jogo ---------- */
const FIRST = ['João', 'Pedro', 'Lucas', 'Mateus', 'Gabriel', 'Rafael', 'Bruno', 'Diego', 'Thiago', 'Felipe', 'Caio', 'Vitor', 'Henrique', 'André', 'Rodrigo', 'Leandro', 'Gustavo', 'Marcelo', 'Renan', 'Igor', 'Samuel', 'Davi', 'Otávio', 'Murilo', 'Nicolas', 'Wesley', 'Jorge', 'Paulo', 'Fábio', 'Eduardo'];
const LAST = ['Silva', 'Santos', 'Oliveira', 'Souza', 'Lima', 'Pereira', 'Costa', 'Ribeiro', 'Almeida', 'Rocha', 'Carvalho', 'Gomes', 'Martins', 'Araújo', 'Barros', 'Moreira', 'Nunes', 'Teixeira', 'Cardoso', 'Mendes', 'Freitas', 'Duarte', 'Batista', 'Pinto', 'Campos'];
const POS = ['GK', 'DEF', 'MID', 'ATT'];
const FORMATIONS = { '4-4-2': [4, 4, 2], '4-3-3': [4, 3, 3], '3-5-2': [3, 5, 2], '5-3-2': [5, 3, 2], '4-5-1': [4, 5, 1] };
const TACTICS = { balanced: 'Equilibrado', attack: 'Ofensivo', defense: 'Defensivo' };
const AI_FORMS = Object.keys(FORMATIONS);
const AI_TACS = ['balanced', 'balanced', 'attack', 'defense'];
const aiForm = t => (t.coach && FORMATIONS[t.coach.form] ? t.coach.form : pick(AI_FORMS));
const aiTac = t => (t.coach && TACTICS[t.coach.style] && rnd() < 0.8 ? t.coach.style : pick(AI_TACS));


function randName(rng = Math.random, used = new Set()) {
  let n, tries = 0;
  do { n = FIRST[Math.floor(rng() * FIRST.length)] + ' ' + LAST[Math.floor(rng() * LAST.length)]; tries++; }
  while (used.has(n) && tries < 40);
  used.add(n);
  return n;
}

function genSquad(str, rng = Math.random) {
  const plan = { GK: 2, DEF: 6, MID: 6, ATT: 4 };
  const used = new Set(), out = [];
  for (const pos of POS) {
    const starters = pos === 'GK' ? 1 : plan[pos] - 2;
    for (let i = 0; i < plan[pos]; i++) {
      const depth = i < starters ? 0 : -6;
      out.push({ id: uid(), name: randName(rng, used), pos, ovr: clamp(Math.round(str + depth + (rng() - 0.5) * 10), 40, 95) });
    }
  }
  return out;
}


/* Times padrão — temporada 26-27.
   Brasil: elencos conferidos no FotMob (out/2026). Europa: elencos de referência.
   O "overall" é uma estimativa (o FotMob não publica overall): baseada em valor de mercado e nível do jogador. */
const REAL_TEAMS = [
  { name: 'Flamengo', short: 'FLA', c1: '#c8102e', c2: '#111111', p: [
    ['GK','Agustín Rossi',77],['GK','Andrew',70],['GK','Dyogo Alves',58],
    ['DEF','Léo Ortiz',76],['DEF','Léo Pereira',75],['DEF','Vitão',74],['DEF','Danilo',70],['DEF','Guillermo Varela',70],['DEF','Emerson Royal',72],['DEF','Ayrton Lucas',72],['DEF','Alex Sandro',69],['DEF','João Victor',60],
    ['MID','Lucas Paquetá',80],['MID','Giorgian de Arrascaeta',78],['MID','Nicolás de la Cruz',75],['MID','Jorginho',74],['MID','Saúl',74],['MID','Erick Pulgar',72],['MID','Evertton Araújo',73],['MID','Anthony Valencia',62],
    ['ATT','Pedro',78],['ATT','Jorge Carrascal',76],['ATT','Samuel Lino',76],['ATT','Luiz Araújo',73],['ATT','Gonzalo Plata',72],['ATT','Bruno Henrique',69],['ATT','Joaquín Freitas',62]] },
  { name: 'Palmeiras', short: 'PAL', c1: '#006437', c2: '#ffffff', p: [
    ['GK','Carlos Miguel',75],['GK','Marcelo Lomba',62],['GK','Bruno',58],
    ['DEF','Agustín Giay',74],['DEF','Khellven',71],['DEF','Alexander Barboza',73],['DEF','Bruno Fuchs',71],['DEF','Gustavo Gómez',74],['DEF','Murilo',73],['DEF','Joaquín Piquerez',74],['DEF','Jefté',70],['DEF','Arthur',67],
    ['MID','Andreas Pereira',76],['MID','Marlon Freitas',73],['MID','Emiliano Martínez',72],['MID','Lucas Evangelista',67],['MID','Mauricio',75],['MID','Larson',61],
    ['ATT','Vitor Roque',79],['ATT','José Manuel López',77],['ATT','Jhon Arias',76],['ATT','Ramón Sosa',73],['ATT','Paulinho',73],['ATT','Felipe Anderson',71],['ATT','Miguel Bilong',58]] },
  { name: 'Corinthians', short: 'COR', c1: '#111111', c2: '#ffffff', p: [
    ['GK','Hugo Souza',74],['GK','Felipe Longo',63],['GK','Kauê Camargo',55],
    ['DEF','Matheuzinho',71],['DEF','Pedro Milans',66],['DEF','Gabriel Paulista',68],['DEF','André Ramalho',68],['DEF','Gustavo Henrique',67],['DEF','João Pedro',64],['DEF','Matheus Bidu',69],['DEF','Fabrizio Angileri',66],['DEF','Hugo',64],
    ['MID','Breno Bidon',74],['MID','Rodrigo Garro',74],['MID','Raniele',70],['MID','André Carrillo',67],['MID','Matheus Pereira',68],['MID','Allan',67],['MID','Charles',64],['MID','Alex Santana',65],
    ['ATT','Yuri Alberto',76],['ATT','Memphis Depay',76],['ATT','Gui Negão',68],['ATT','Kaio César',68],['ATT','Jesse Lingard',67],['ATT','Vitinho',66],['ATT','Pedro Raul',66]] },
  { name: 'São Paulo', short: 'SAO', c1: '#e30613', c2: '#ffffff', p: [
    ['GK','Rafael',72],['GK','Carlos Coronel',68],
    ['DEF','Rafael Tolói',70],['DEF','Robert Arboleda',74],['DEF','Sabino',71],['DEF','Enzo Díaz',70],['DEF','Wendell',71],['DEF','Lucas Ramon',66],['DEF','Aurélio Buta',68],['DEF','Domingos Duarte',68],['DEF','Pedro Lima',66],['DEF','Iago Borduchi',66],
    ['MID','Lucas Moura',73],['MID','Marcos Antônio',72],['MID','Damián Bobadilla',72],['MID','Pablo Maia',70],['MID','Cédric Soares',66],['MID','Newton',66],['MID','Danielzinho',66],['MID','Cauly',66],
    ['ATT','Luciano',76],['ATT','Jonathan Calleri',74],['ATT','Artur',72],['ATT','Ferreira',70],['ATT','André Silva',68],['ATT','Victor Sá',68],['ATT','Tetê',67]] },
  { name: 'Real Madrid', short: 'RMA', c1: '#f2f2f2', c2: '#1b3a8a', p: [
    ['GK','Thibaut Courtois',89],['GK','Andriy Lunin',77],
    ['DEF','Dani Carvajal',82],['DEF','Trent Alexander-Arnold',84],['DEF','Éder Militão',83],['DEF','Antonio Rüdiger',85],['DEF','Dean Huijsen',82],['DEF','Raúl Asencio',77],['DEF','David Alaba',78],['DEF','Ferland Mendy',80],['DEF','Álvaro Carreras',80],
    ['MID','Jude Bellingham',90],['MID','Federico Valverde',87],['MID','Aurélien Tchouaméni',85],['MID','Eduardo Camavinga',83],['MID','Arda Güler',84],['MID','Franco Mastantuono',78],['MID','Dani Ceballos',75],
    ['ATT','Kylian Mbappé',92],['ATT','Vinícius Júnior',89],['ATT','Rodrygo',83],['ATT','Brahim Díaz',80],['ATT','Endrick',76]] },
  { name: 'Barcelona', short: 'BAR', c1: '#004d98', c2: '#edbb00', p: [
    ['GK','Joan García',82],['GK','Wojciech Szczęsny',78],
    ['DEF','Jules Koundé',86],['DEF','Ronald Araújo',84],['DEF','Pau Cubarsí',84],['DEF','Íñigo Martínez',82],['DEF','Alejandro Balde',82],['DEF','Gerard Martín',76],['DEF','Eric García',77],
    ['MID','Pedri',89],['MID','Frenkie de Jong',86],['MID','Dani Olmo',83],['MID','Gavi',82],['MID','Fermín López',82],['MID','Marc Casadó',77],['MID','Marc Bernal',76],
    ['ATT','Lamine Yamal',92],['ATT','Raphinha',88],['ATT','Robert Lewandowski',87],['ATT','Marcus Rashford',82],['ATT','Ferran Torres',80]] },
  { name: 'Manchester City', short: 'MCI', c1: '#6cabdd', c2: '#1c2c5b', p: [
    ['GK','Gianluigi Donnarumma',88],['GK','James Trafford',77],
    ['DEF','Joško Gvardiol',85],['DEF','Rúben Dias',86],['DEF','Nathan Aké',80],['DEF','John Stones',82],['DEF','Abdukodir Khusanov',78],['DEF','Matheus Nunes',80],['DEF','Rayan Aït-Nouri',80],['DEF','Rico Lewis',77],
    ['MID','Rodri',91],['MID','Bernardo Silva',87],['MID','Phil Foden',86],['MID','Tijjani Reijnders',84],['MID','Rayan Cherki',82],['MID','Mateo Kovačić',82],['MID','Nico González',80],
    ['ATT','Erling Haaland',93],['ATT','Jérémy Doku',83],['ATT','Omar Marmoush',82],['ATT','Antoine Semenyo',80],['ATT','Savinho',80]] },
  { name: 'Bayern de Munique', short: 'BAY', c1: '#dc052d', c2: '#ffffff', p: [
    ['GK','Manuel Neuer',84],['GK','Jonas Urbig',70],
    ['DEF','Dayot Upamecano',83],['DEF','Kim Min-jae',81],['DEF','Jonathan Tah',83],['DEF','Alphonso Davies',82],['DEF','Josip Stanišić',78],['DEF','Sacha Boey',74],['DEF','Raphaël Guerreiro',80],
    ['MID','Joshua Kimmich',87],['MID','Jamal Musiala',89],['MID','Michael Olise',87],['MID','Leon Goretzka',82],['MID','Aleksandar Pavlović',80],['MID','Konrad Laimer',79],['MID','Lennart Karl',76],
    ['ATT','Harry Kane',92],['ATT','Luis Díaz',87],['ATT','Serge Gnabry',82],['ATT','Nicolas Jackson',76]] }
];


/* Times adicionais (40). Elencos de REFERÊNCIA: nomes e overall estimados a partir do que eu conheço,
   ainda NÃO conferidos no FotMob. Ajuste no Modo Editar. Formato: região|nome|sigla|cor1|cor2|pos nome overall;... */
const EXTRA_DATA = `
BR|Fluminense|FLU|#7a1230|#ffffff|G Fábio 72;G Vitor Eudes 62;D Samuel Xavier 70;D Thiago Silva 73;D Ignácio 70;D Freytes 68;D Manoel 70;D Renê 68;D Gabriel Fuentes 70;M Martinelli 74;M Hércules 71;M Nonato 70;M Facundo Bernal 70;M Lima 70;M Kevin Serna 70;A Germán Cano 75;A John Kennedy 73;A Canobbio 72;A Everaldo 70;A Keno 68
BR|Botafogo|BOT|#111111|#ffffff|G John 72;G Léo Linck 66;D Vitinho 70;D Bastos 69;D Jair 68;D Cuiabano 69;D Alex Telles 70;D Ferraresi 71;M Danilo Barbosa 70;M Gregore 71;M Álvaro Montoro 70;M Santi Rodríguez 69;M Savarino 73;A Matheus Martins 71;A Arthur Cabral 72;A Joaquín Correa 70;A Rwan Cruz 66
BR|Cruzeiro|CRU|#1c4fa3|#ffffff|G Cássio 72;G Otávio 62;D William 69;D Fabrício Bruno 72;D João Marcelo 66;D Jonathan Jesus 69;D Kaiki 68;D Lucas Villalba 68;M Lucas Romero 71;M Christian 70;M Matheus Henrique 71;M Lucas Silva 70;M Eduardo 68;M Wanderson 69;A Kaio Jorge 73;A Arroyo 70;A Bruno Rodrigues 70;A Marquinhos 70
BR|Atlético-MG|CAM|#111111|#ffffff|G Everson 72;G Matheus Mendes 62;D Natanael 70;D Lyanco 70;D Ruan 68;D Júnior Alonso 70;D Renan Lodi 71;D Guilherme Arana 72;M Alan Franco 71;M Igor Gomes 69;M Gustavo Scarpa 74;M Bernard 70;M Fausto Vera 69;A Hulk 75;A Cuello 70;A Biel 68
BR|Santos|SAN|#f2f2f2|#111111|G Diógenes 70;G João Paulo 67;G Gabriel Brazão 69;D Rodinei 70;D Igor Vinícius 69;D Gabriel Menino 70;D Lucas Veríssimo 72;D Luan Peres 70;D Gonzalo Escobar 69;D Vinicius Lira 69;D João Ananias 62;M Philippe Coutinho 76;M Arthur 73;M Christian Oliva 72;M Willian Arão 71;M João Schmidt 70;M Benjamín Rollheiser 72;M Thaciano 70;M Gabriel Bontempo 69;M Pepê Fermino 66;M Gustavo Henrique 66;A Neymar 78;A Gabriel Barbosa 74;A Rony 72;A Everton Cebolinha 71;A Álvaro Barreal 70;A Miguel Terceros 70;A Moisés 69;A Gustavo Caballero 68
BR|Grêmio|GRE|#0d80bf|#111111|G Weverton 74;G Gabriel Grando 64;D Gustavo Martins 70;D Jemerson 69;D Kannemann 71;D Mayk 66;D Reinaldo 70;D João Pedro 68;M Villasanti 73;M Cristaldo 71;M Dodi 70;M Edenílson 70;M Arthur 72;M Monsalve 70;A Braithwaite 72;A Soteldo 73;A Carlos Vinícius 70;A Aravena 71
BR|Internacional|INE|#e30613|#ffffff|G Sergio Rochet 72;G Anthoni 66;D Bruno Gomes 68;D Juninho Capixaba 69;D Aguirre 68;D Alexandro Bernabei 69;D Kauã Prates 68;D Ronaldo Mendes 68;M Alan Patrick 74;M Thiago Maia 71;M Ricardo Mathias 68;M Johan Carbonero 70;M Fernando 70;A Borré 71;A Wesley 71;A Enner Valencia 72;A Lucas Alario 70
BR|Vasco da Gama|VAS|#111111|#ffffff|G Léo Jardim 74;G Daniel Fuzato 66;D Paulo Henrique 69;D Léo 70;D Robert Renan 70;D Lucas Piton 70;D Maicon 69;D Carlos Cuesta 69;M Hugo Moura 70;M Barros 70;M Thiago Mendes 69;M Tchê Tchê 69;M Johan Rojas 68;A Vegetti 75;A Rayan 72;A David 70;A Nuno Moreira 70;A Adson 69
BR|Bahia|BAH|#1d4fa0|#e30613|G Ronaldo 70;G Marcos Felipe 69;D Gilberto 70;D Kanu 70;D David Duarte 69;D Santiago Mingo 68;D Luciano Juba 71;D Ramos Mingo 68;M Jean Lucas 71;M Rezende 70;M Everton Ribeiro 72;M Acevedo 70;M Erick 69;A Willian José 70;A Ademir 71;A Erick Pulga 74;A Michel Araújo 70
BR|Athletico Paranaense|CAP|#c8102e|#111111|G Santos 72;G Mycael 64;D Léo Godoy 69;D Thiago Heleno 68;D Kaique Rocha 70;D Lucas Esteves 68;D Benavídez 69;M Christian 70;M Fernandinho 72;M Bruno Zapelli 71;M Erick 70;M Léo Cittadini 68;A Mastriani 71;A Kevin Viveros 71;A Pablo 72;A Julimar 69
BR|RB Bragantino|BRG|#e30613|#ffffff|G Cleiton 72;G Lucão 66;D Pedro Henrique 70;D Eduardo Santos 68;D Gustavo Marques 69;D Hurtado 69;D Agustín Sant'Anna 68;M Jhon Jhon 71;M Eric Ramires 70;M Matheus Fernandes 70;M Gustavinho 69;M Jadsom Silva 68;A Eduardo Sasha 72;A Henry Mosquera 72;A Helinho 70;A Lincoln 68;A Vinicinho 68
EU|Arsenal|ARS|#ef0107|#ffffff|G David Raya 85;G Kepa Arrizabalaga 76;D Ben White 83;D William Saliba 89;D Gabriel Magalhães 87;D Jurriën Timber 84;D Riccardo Calafiori 83;D Piero Hincapié 80;D Cristhian Mosquera 78;M Declan Rice 89;M Martín Zubimendi 84;M Martin Ødegaard 89;M Mikel Merino 82;M Eberechi Eze 83;M Christian Nørgaard 76;A Bukayo Saka 90;A Gabriel Martinelli 82;A Viktor Gyökeres 86;A Leandro Trossard 80;A Gabriel Jesus 79;A Noni Madueke 80
EU|Liverpool|LIV|#c8102e|#ffffff|G Alisson 87;G Giorgi Mamardashvili 82;D Virgil van Dijk 87;D Ibrahima Konaté 84;D Milos Kerkez 80;D Andy Robertson 80;D Conor Bradley 80;D Joe Gomez 78;D Jeremie Frimpong 80;M Ryan Gravenberch 86;M Alexis Mac Allister 85;M Dominik Szoboszlai 86;M Florian Wirtz 87;M Curtis Jones 79;M Wataru Endō 75;A Mohamed Salah 90;A Alexander Isak 87;A Cody Gakpo 83;A Hugo Ekitiké 82;A Federico Chiesa 76
EU|Chelsea|CHE|#034694|#ffffff|G Robert Sánchez 78;G Filip Jørgensen 77;D Reece James 84;D Levi Colwill 82;D Wesley Fofana 80;D Marc Cucurella 82;D Trevoh Chalobah 78;D Malo Gusto 80;D Jorrel Hato 78;M Enzo Fernández 86;M Moisés Caicedo 86;M Cole Palmer 89;M Romeo Lavia 78;M Andrey Santos 77;M Pedro Neto 82;A João Pedro 83;A Liam Delap 78;A Estêvão 82;A Jamie Gittens 79;A Alejandro Garnacho 80
EU|Manchester United|MUN|#da291c|#ffffff|G Senne Lammens 78;G André Onana 78;D Lisandro Martínez 84;D Matthijs de Ligt 82;D Leny Yoro 80;D Diogo Dalot 80;D Luke Shaw 80;D Harry Maguire 78;D Noussair Mazraoui 79;M Bruno Fernandes 87;M Casemiro 80;M Kobbie Mainoo 80;M Manuel Ugarte 78;M Mason Mount 78;M Matheus Cunha 85;A Bryan Mbeumo 83;A Benjamin Šeško 82;A Amad Diallo 82;A Joshua Zirkzee 76
EU|Tottenham|TOT|#132257|#ffffff|G Guglielmo Vicario 82;G Antonín Kinský 72;D Cristian Romero 85;D Micky van de Ven 84;D Pedro Porro 83;D Destiny Udogie 80;D Djed Spence 78;D Kevin Danso 78;M James Maddison 83;M Rodrigo Bentancur 80;M João Palhinha 80;M Lucas Bergvall 79;M Xavi Simons 83;M Pape Matar Sarr 79;A Mohammed Kudus 83;A Dominic Solanke 80;A Richarlison 79;A Dejan Kulusevski 82;A Brennan Johnson 79;A Mathys Tel 76
EU|Newcastle United|NEW|#111111|#ffffff|G Nick Pope 78;G Aaron Ramsdale 77;D Sven Botman 82;D Fabian Schär 78;D Dan Burn 78;D Tino Livramento 82;D Lewis Hall 79;D Malick Thiaw 80;D Kieran Trippier 78;M Bruno Guimarães 86;M Sandro Tonali 85;M Joelinton 82;M Joe Willock 76;M Jacob Ramsey 76;A Anthony Gordon 83;A Nick Woltemade 82;A Harvey Barnes 80;A Anthony Elanga 78;A Yoane Wissa 80
EU|Aston Villa|AVL|#670e36|#95bfe5|G Emiliano Martínez 85;G Marco Bizot 72;D Pau Torres 81;D Ezri Konsa 82;D Matty Cash 80;D Lucas Digne 78;D Ian Maatsen 79;D Tyrone Mings 76;D Victor Lindelöf 77;M Youri Tielemans 82;M Boubacar Kamara 83;M John McGinn 80;M Morgan Rogers 85;M Amadou Onana 80;A Ollie Watkins 82;A Leon Bailey 77;A Donyell Malen 80;A Emiliano Buendía 77;A Evann Guessand 76
EU|Paris Saint-Germain|PSG|#004170|#da291c|G Lucas Chevalier 82;G Matvey Safonov 80;D Achraf Hakimi 87;D Marquinhos 86;D Willian Pacho 84;D Nuno Mendes 86;D Lucas Hernández 80;D Lucas Beraldo 77;M Vitinha 88;M João Neves 86;M Fabián Ruiz 84;M Warren Zaïre-Emery 83;M Désiré Doué 85;M Senny Mayulu 76;A Ousmane Dembélé 90;A Khvicha Kvaratskhelia 87;A Bradley Barcola 83;A Gonçalo Ramos 80
EU|Olympique de Marseille|OM|#2faee0|#ffffff|G Gerónimo Rulli 79;G Jeffrey de Lange 73;D Leonardo Balerdi 78;D Facundo Medina 79;D Nayef Aguerd 78;D Amir Murillo 76;D Benjamin Pavard 80;D Emerson Palmieri 75;M Pierre-Emile Højbjerg 80;M Matt O'Riley 79;M Geoffrey Kondogbia 76;M Angel Gomes 77;M Bilal Nadir 72;A Mason Greenwood 83;A Amine Gouiri 78;A Igor Paixão 77;A Timothy Weah 75;A Pierre-Emerick Aubameyang 76
EU|AS Monaco|MON|#e51b24|#ffffff|G Philipp Köhn 77;G Lukas Hradecky 76;D Thilo Kehrer 77;D Wilfried Singo 78;D Caio Henrique 79;D Vanderson 78;D Eric Dier 76;D Mohammed Salisu 78;M Lamine Camara 80;M Maghnes Akliouche 82;M Denis Zakaria 78;M Aleksandr Golovin 79;M Paul Pogba 72;A Folarin Balogun 80;A Mika Biereth 77;A Takumi Minamino 76;A Eliesse Ben Seghir 78;A George Ilenikhena 76
EU|Inter de Milão|INT|#0068a8|#111111|G Yann Sommer 80;G Josep Martínez 75;D Alessandro Bastoni 87;D Francesco Acerbi 80;D Denzel Dumfries 82;D Federico Dimarco 85;D Yann Bisseck 80;D Manuel Akanji 83;D Carlos Augusto 78;M Nicolò Barella 87;M Hakan Çalhanoğlu 86;M Henrikh Mkhitaryan 80;M Piotr Zieliński 82;M Petar Sučić 78;M Davide Frattesi 80;A Lautaro Martínez 89;A Marcus Thuram 85;A Ange-Yoan Bonny 76;A Francesco Pio Esposito 75
EU|Milan|MIL|#fb090b|#111111|G Mike Maignan 87;G Pietro Terracciano 74;D Strahinja Pavlović 78;D Fikayo Tomori 82;D Matteo Gabbia 76;D Davide Calabria 76;D Álex Jiménez 76;D Pervis Estupiñán 77;D Koni De Winter 75;M Luka Modrić 82;M Adrien Rabiot 83;M Youssouf Fofana 80;M Samuele Ricci 78;M Ardon Jashari 77;M Yunus Musah 76;A Christian Pulisic 83;A Rafael Leão 86;A Christopher Nkunku 80;A Santiago Giménez 79;A Niclas Füllkrug 76
EU|Juventus|JUV|#111111|#ffffff|G Michele Di Gregorio 77;G Mattia Perin 74;D Gleison Bremer 84;D Federico Gatti 77;D Pierre Kalulu 79;D Andrea Cambiaso 80;D Lloyd Kelly 77;D Juan Cabal 76;M Manuel Locatelli 80;M Khéphren Thuram 82;M Teun Koopmeiners 82;M Weston McKennie 78;M Nicolò Fagioli 76;M Douglas Luiz 77;A Kenan Yıldız 84;A Dušan Vlahović 82;A Jonathan David 80;A Francisco Conceição 80;A Lois Openda 78
EU|Napoli|NAP|#12a0d7|#ffffff|G Alex Meret 79;G Vanja Milinković-Savić 77;D Alessandro Buongiorno 82;D Amir Rrahmani 80;D Giovanni Di Lorenzo 80;D Sam Beukema 80;D Leonardo Spinazzola 76;D Mathías Olivera 77;D Miguel Gutiérrez 76;M Scott McTominay 84;M Stanislav Lobotka 83;M Kevin De Bruyne 86;M Billy Gilmour 78;M Frank Anguissa 81;A Romelu Lukaku 82;A Rasmus Højlund 78;A David Neres 80;A Noa Lang 79;A Matteo Politano 78
EU|Atalanta|ATA|#1e71b8|#111111|G Marco Carnesecchi 80;G Francesco Rossi 70;D Isak Hien 79;D Berat Djimsiti 78;D Sead Kolašinac 76;D Odilon Kossounou 78;D Raoul Bellanova 80;D Giorgio Scalvini 78;M Éderson 82;M Marten de Roon 78;M Mario Pašalić 79;M Lazar Samardžić 79;M Charles De Ketelaere 82;A Ademola Lookman 83;A Gianluca Scamacca 80;A Nikola Krstović 76;A Daniel Maldini 74
EU|Roma|ROM|#8e1f2f|#f0bc42|G Mile Svilar 82;G Pierluigi Gollini 72;D Gianluca Mancini 80;D Evan Ndicka 80;D Mario Hermoso 78;D Zeki Çelik 76;D Angeliño 77;D Devyne Rensch 74;M Lorenzo Pellegrini 80;M Manu Koné 80;M Bryan Cristante 78;M Niccolò Pisilli 74;M Neil El Aynaoui 77;M Leandro Paredes 74;A Paulo Dybala 83;A Matías Soulé 80;A Artem Dovbyk 78;A Stephan El Shaarawy 76;A Evan Ferguson 74
EU|Atlético de Madrid|ATM|#cb3524|#ffffff|G Jan Oblak 86;G Juan Musso 77;D José María Giménez 82;D Robin Le Normand 80;D Marcos Llorente 83;D Nahuel Molina 78;D Matteo Ruggeri 78;D David Hancko 80;D Clément Lenglet 76;M Koke 81;M Pablo Barrios 80;M Rodrigo De Paul 80;M Johnny Cardoso 77;M Álex Baena 82;M Giuliano Simeone 78;A Julián Álvarez 88;A Antoine Griezmann 86;A Alexander Sørloth 80;A Thiago Almada 80
EU|Borussia Dortmund|BVB|#fde100|#111111|G Gregor Kobel 86;G Alexander Meyer 74;D Waldemar Anton 82;D Nico Schlotterbeck 83;D Niklas Süle 80;D Julian Ryerson 80;D Daniel Svensson 78;D Ramy Bensebaini 78;M Felix Nmecha 82;M Pascal Groß 80;M Julian Brandt 82;M Marcel Sabitzer 79;M Jobe Bellingham 79;M Carney Chukwuemeka 75;A Serhou Guirassy 84;A Karim Adeyemi 80;A Maximilian Beier 79;A Fábio Silva 76;A Yan Couto 76
EU|Bayer Leverkusen|B04|#e32219|#111111|G Mark Flekken 78;G Janis Blaswich 74;D Jarell Quansah 78;D Loïc Badé 78;D Jeanuël Belocian 77;D Alejandro Grimaldo 85;D Arthur 78;D Edmond Tapsoba 82;M Exequiel Palacios 82;M Robert Andrich 79;M Aleix García 80;M Ibrahim Maza 78;M Malik Tillman 80;A Patrik Schick 82;A Jonas Hofmann 78;A Martin Terrier 78;A Nathan Tella 77;A Christian Kofane 76
EU|RB Leipzig|RBL|#dd0741|#ffffff|G Péter Gulácsi 79;G Maarten Vandevoordt 78;D Castello Lukeba 82;D Willi Orbán 77;D El Chadaille Bitshiabu 76;D David Raum 79;D Lutsharel Geertruida 80;D Ridle Baku 77;D Benjamin Henrichs 76;M Nicolas Seiwald 79;M Christoph Baumgartner 80;M Arthur Vermeeren 76;M Assan Ouédraogo 76;M Brajan Gruda 78;A Yan Diomande 79;A Antonio Nusa 78;A Johan Bakayoko 77;A Conrad Harder 75;A Rômulo 74
EU|Benfica|BEN|#e30613|#ffffff|G Anatoliy Trubin 80;G Samuel Soares 72;D Nicolás Otamendi 79;D António Silva 80;D Alexander Bah 77;D Samuel Dahl 76;D Tomás Araújo 77;D Fredrik Aursnes 77;M Florentino Luís 78;M Richard Ríos 78;M Leandro Barreiro 76;M Orkun Kökçü 80;M Enzo Barrenechea 74;A Vangelis Pavlidis 80;A Andreas Schjelderup 78;A Rafa Silva 79;A Kerem Aktürkoğlu 78;A Heorhii Sudakov 78
EU|FC Porto|POR|#003e7e|#ffffff|G Diogo Costa 83;G Cláudio Ramos 72;D Jakub Kiwior 78;D Nehuén Pérez 76;D Alberto Costa 76;D Martim Fernandes 74;D Zaidu Sanusi 74;D Jan Bednarek 76;D Francisco Moura 76;M Alan Varela 79;M Victor Froholdt 77;M Pepê 79;M Gabri Veiga 78;M Stephen Eustáquio 78;M Rodrigo Mora 76;A Samu Aghehowa 81;A William Gomes 77;A Luuk de Jong 74;A Borja Sainz 77;A Gabriel Veron 76
EU|Sporting CP|SCP|#00693e|#ffffff|G Rui Silva 79;G Diego Callai 70;D Ousmane Diomande 80;D Zeno Debast 79;D Gonçalo Inácio 82;D Maxi Araújo 79;D Matheus Reis 74;D Eduardo Quaresma 76;M Morten Hjulmand 83;M Pedro Gonçalves 82;M Hidemasa Morita 78;M Geny Catamo 77;M Daniel Bragança 77;A Luis Suárez 78;A Francisco Trincão 80;A Geovany Quenda 79;A Fotis Ioannidis 76;A Nuno Santos 77
EU|Ajax|AJA|#d2122e|#ffffff|G Remko Pasveer 74;G Jay Gorter 72;D Josip Šutalo 78;D Youri Baas 76;D Anton Gaaei 74;D Jakov Medić 74;D Owen Wijndal 74;D Jorthy Mokio 72;M Jordan Henderson 76;M Kenneth Taylor 78;M Davy Klaassen 76;M Mika Godts 79;M Oscar Gloukh 74;M Branco van den Boomen 74;A Wout Weghorst 75;A Steven Berghuis 76;A Bertrand Traoré 75;A Carlos Forbs 75;A Kristian Hlynsson 72
EU|PSV Eindhoven|PSV|#e30613|#ffffff|G Matej Kovář 76;G Joël Drommel 72;D Jordan Teze 77;D Ryan Flamingo 74;D Olivier Boscagli 77;D Sergiño Dest 78;D Mauro Júnior 74;D Yarek Gasiorowski 74;M Jerdy Schouten 77;M Joey Veerman 79;M Ismael Saibari 78;M Guus Til 74;M Couhaib Driouech 74;A Luuk de Jong 76;A Ricardo Pepi 74;A Ivan Perišić 77;A Dennis Man 74;A Esmir Bajraktarević 74
EU|Feyenoord|FEY|#e30613|#111111|G Timon Wellenreuther 74;G Justin Bijlow 74;D Gernot Trauner 76;D Hugo Bueno 74;D Givairo Read 72;D Jordan Lotomba 73;D Jeyland Mitchell 72;D Bart Nieuwkoop 73;M Quinten Timber 80;M Hwang In-beom 78;M Antoni Milambo 76;M Calvin Stengs 75;M Sem Steijn 74;A Ayase Ueda 76;A Anis Hadj-Moussa 76;A Julián Carranza 75;A Casper Tengstedt 72
EU|Athletic Club|ATH|#ee2523|#ffffff|G Unai Simón 83;G Álex Padilla 70;D Dani Vivian 80;D Aitor Paredes 77;D Yuri Berchiche 77;D Óscar de Marcos 76;D Yeray Álvarez 78;D Andoni Gorosabel 76;M Mikel Jauregizar 78;M Oihan Sancet 81;M Beñat Prados 76;M Unai Gómez 75;M Iñigo Ruiz de Galarreta 77;A Nico Williams 86;A Iñaki Williams 80;A Gorka Guruzeta 77;A Álex Berenguer 78;A Maroan Sannadi 72
EU|Villarreal|VIL|#fbe11d|#005187|G Luiz Júnior 77;G Arnau Tenas 72;D Rafa Marín 77;D Willy Kambwala 77;D Sergi Cardona 76;D Alfonso Pedraza 77;D Logan Costa 77;D Juan Foyth 79;M Pape Gueye 78;M Santi Comesaña 78;M Dani Parejo 77;M Thomas Partey 80;M Alberto Moleiro 79;M Ramón Terrats 74;A Georges Mikautadze 80;A Ayoze Pérez 77;A Nicolas Pépé 76;A Tajon Buchanan 75;A Gerard Moreno 76
EU|Real Sociedad|RSO|#0067b1|#ffffff|G Álex Remiro 78;G Unai Marrero 70;D Igor Zubeldia 78;D Aritz Elustondo 75;D Jon Aramburu 76;D Aihen Muñoz 76;D Duje Ćaleta-Car 77;D Jon Martín 74;M Brais Méndez 80;M Luka Sučić 77;M Arsen Zakharyan 76;M Beñat Turrientes 74;M Jon Gorrotxategi 74;A Takefusa Kubo 82;A Mikel Oyarzabal 85;A Sergio Gómez 75;A Orri Óskarsson 75;A Ander Barrenetxea 77
`;
const VERIFIED_EXTRA = ['Santos']; // conferidos no FotMob
const POS_CODE = { G: 'GK', D: 'DEF', M: 'MID', A: 'ATT' };
function parseExtra() {
  return EXTRA_DATA.trim().split('\n').map(ln => {
    const [reg, name, short, c1, c2, sq] = ln.split('|');
    const players = sq.split(';').map(x => {
      const m = x.trim().match(/^([GDMA]) (.+) (\d+)$/);
      return { id: uid(), name: m[2], pos: POS_CODE[m[1]], ovr: +m[3] };
    });
    return { reg, name, short, c1, c2, players };
  });
}

/* Treinadores (referência, não conferidos no FotMob). Formato: nome, nível, formação, estilo. */
const COACH_DATA = {
  'Flamengo': ['Filipe Luís', 80, '4-3-3', 'attack'], 'Palmeiras': ['Abel Ferreira', 85, '4-4-2', 'balanced'],
  'Corinthians': ['Fernando Diniz', 74, '4-3-3', 'attack'], 'São Paulo': ['Hernán Crespo', 74, '4-4-2', 'balanced'],
  'Real Madrid': ['Álvaro Arbeloa', 80, '4-3-3', 'balanced'], 'Barcelona': ['Hansi Flick', 88, '4-3-3', 'attack'],
  'Manchester City': ['Pep Guardiola', 93, '4-3-3', 'attack'], 'Bayern de Munique': ['Vincent Kompany', 87, '4-3-3', 'attack'],
  'Fluminense': ['Luis Zubeldía', 78, '4-4-2', 'balanced'], 'Botafogo': ['Davide Ancelotti', 74, '4-3-3', 'balanced'],
  'Cruzeiro': ['Leonardo Jardim', 78, '4-3-3', 'balanced'], 'Atlético-MG': ['Eduardo Domínguez', 74, '4-4-2', 'balanced'],
  'Santos': ['Juan Pablo Vojvoda', 74, '4-4-2', 'balanced'], 'Grêmio': ['Mano Menezes', 74, '4-4-2', 'defense'],
  'Internacional': ['Ramón Díaz', 76, '4-4-2', 'attack'], 'Vasco da Gama': ['Renato Gaúcho', 72, '4-4-2', 'attack'],
  'Bahia': ['Rogério Ceni', 76, '4-3-3', 'attack'], 'Athletico Paranaense': ['Odair Hellmann', 70, '4-4-2', 'balanced'],
  'RB Bragantino': ['Fernando Seabra', 70, '4-3-3', 'attack'],
  'Arsenal': ['Mikel Arteta', 88, '4-3-3', 'balanced'], 'Liverpool': ['Arne Slot', 85, '4-3-3', 'attack'],
  'Chelsea': ['Liam Rosenior', 76, '4-3-3', 'balanced'], 'Manchester United': ['Michael Carrick', 76, '4-4-2', 'balanced'],
  'Tottenham': ['Thomas Frank', 78, '4-3-3', 'balanced'], 'Newcastle United': ['Eddie Howe', 82, '4-3-3', 'attack'],
  'Aston Villa': ['Unai Emery', 85, '4-4-2', 'balanced'], 'Paris Saint-Germain': ['Luis Enrique', 90, '4-3-3', 'attack'],
  'Olympique de Marseille': ['Habib Beye', 72, '4-3-3', 'balanced'], 'AS Monaco': ['Sébastien Pocognoli', 74, '3-5-2', 'balanced'],
  'Inter de Milão': ['Cristian Chivu', 80, '3-5-2', 'balanced'], 'Milan': ['Massimiliano Allegri', 84, '3-5-2', 'defense'],
  'Juventus': ['Luciano Spalletti', 82, '4-3-3', 'balanced'], 'Napoli': ['Antonio Conte', 86, '3-5-2', 'balanced'],
  'Atalanta': ['Raffaele Palladino', 74, '3-5-2', 'attack'], 'Roma': ['Gian Piero Gasperini', 82, '3-5-2', 'attack'],
  'Atlético de Madrid': ['Diego Simeone', 87, '5-3-2', 'defense'], 'Borussia Dortmund': ['Niko Kovač', 78, '4-4-2', 'balanced'],
  'Bayer Leverkusen': ['Kasper Hjulmand', 76, '4-3-3', 'balanced'], 'RB Leipzig': ['Ole Werner', 76, '4-4-2', 'balanced'],
  'Benfica': ['José Mourinho', 85, '4-4-2', 'defense'], 'FC Porto': ['Francesco Farioli', 80, '4-3-3', 'attack'],
  'Sporting CP': ['Rui Borges', 76, '3-5-2', 'attack'], 'Ajax': ['John Heitinga', 66, '4-3-3', 'attack'],
  'PSV Eindhoven': ['Peter Bosz', 77, '4-3-3', 'attack'], 'Feyenoord': ['Robin van Persie', 68, '4-3-3', 'attack'],
  'Athletic Club': ['Ernesto Valverde', 80, '4-4-2', 'balanced'], 'Villarreal': ['Marcelino', 79, '4-4-2', 'balanced'],
  'Real Sociedad': ['Pellegrino Matarazzo', 72, '4-3-3', 'balanced']
};
function defaultCoach(t) {
  const d = COACH_DATA[t.name];
  return d ? { name: d[0], ovr: d[1], form: d[2], style: d[3] } : { name: 'Treinador ' + (t.short || ''), ovr: 65, form: '4-4-2', style: 'balanced' };
}
function ensureCoach(t) {
  const c = t.coach;
  if (!c || typeof c.name !== 'string') { t.coach = defaultCoach(t); return; }
  c.ovr = clamp(parseInt(c.ovr) || 65, 40, 99);
  if (!FORMATIONS[c.form]) c.form = '4-4-2';
  if (!TACTICS[c.style]) c.style = 'balanced';
}

function buildDefaultTeams() {
  const base = REAL_TEAMS.map((t, i) => ({
    id: 't' + i, reg: i < 4 ? 'BR' : 'EU', src: i < 4 ? 'fotmob' : 'ref',
    name: t.name, short: t.short, c1: t.c1, c2: t.c2,
    players: t.p.map(x => ({ id: uid(), name: x[1], pos: x[0], ovr: x[2] }))
  }));
  const extra = parseExtra().map((t, i) => ({ id: 'x' + i, ...t, src: VERIFIED_EXTRA.includes(t.name) ? 'fotmob' : 'ref' }));
  return base.concat(extra).map(t => ({ ...t, coach: defaultCoach(t) }));
}

/* ---------- Banco de dados (times editáveis) ---------- */
const db = { teams: [] };
function loadDB() {
  const s = store.get('gdp_teams_v4');
  db.teams = Array.isArray(s) && s.length >= 2 ? s : buildDefaultTeams();
  db.teams.forEach(ensureCoach);
}
const saveTeams = () => store.set('gdp_teams_v4', db.teams);
const teamById = id => db.teams.find(t => t.id === id);
const badge = (t, big) => `<span class="badge ${big ? 'big' : ''}" style="--c1:${esc(t.c1)};--c2:${esc(t.c2)}">${esc(t.short)}</span>`;

/* ---------- Escalação e força ---------- */
const mkEntry = (p, pos, ovr) => ({ id: p.id, name: p.name, pos, ovr, ref: p, yc: 0, off: false });

function autoLineup(team, formation, un = {}, start = null) {
  if (start && start.length) {
    const out = [], taken = new Set();
    const byId = id => team.players.find(x => x.id === id);
    start.forEach(id => { const p = byId(id); if (p && !un[p.id]) { out.push(mkEntry(p, p.pos, p.ovr)); taken.add(p.id); } });
    start.filter(id => { const p = byId(id); return !p || un[p.id]; }).forEach(id => {
      const p0 = byId(id), pos = p0 ? p0.pos : 'MID';
      const free = team.players.filter(x => !un[x.id] && !taken.has(x.id)).sort((a, b) => b.ovr - a.ovr);
      const rep = free.find(x => x.pos === pos) || free[0];
      if (rep) { out.push(mkEntry(rep, rep.pos, rep.ovr)); taken.add(rep.id); }
    });
    if (out.length >= 11) return out.slice(0, 11);
  }
  const [d, mi, a] = FORMATIONS[formation] || FORMATIONS['4-4-2'];
  const need = { GK: 1, DEF: d, MID: mi, ATT: a };
  let pool = team.players.filter(p => !un[p.id]).sort((x, y) => y.ovr - x.ovr);
  const out = [];
  for (const pos of POS) {
    pool.filter(p => p.pos === pos).slice(0, need[pos]).forEach(p => {
      out.push(mkEntry(p, pos, p.ovr));
      pool = pool.filter(x => x !== p);
    });
  }
  for (const pos of POS) {
    let have = out.filter(e => e.pos === pos).length;
    while (have < need[pos]) {
      const p = pool.shift();
      if (p) out.push(mkEntry(p, pos, Math.max(35, p.ovr - (pos === 'GK' ? 25 : 8))));
      else out.push({ id: uid(), name: 'Reserva', pos, ovr: 40, ref: null, yc: 0, off: false });
      have++;
    }
  }
  return out;
}

function strength(lineup, tactic, formation) {
  const by = pos => lineup.filter(p => p.pos === pos);
  const sum = a => a.reduce((s, p) => s + p.ovr, 0);
  const avg = a => (a.length ? sum(a) / a.length : 50);
  const G = by('GK'), D = by('DEF'), M = by('MID'), A = by('ATT');
  const gk = G.length ? G[0].ovr : 50;
  let def = (sum(D) + gk * 1.5) / (D.length + 1.5);
  let mid = avg(M) * 0.8 + avg(A) * 0.1 + avg(D) * 0.1;
  let att = (sum(A) + sum(M) * 0.5) / ((A.length + M.length * 0.5) || 1);
  const [fd, fm, fa] = FORMATIONS[formation] || [4, 4, 2];
  def += (fd - 4) * 1.5; mid += (fm - 4) * 1.5; att += (fa - 2) * 1.5;
  const t = { attack: [4, -4, 1], defense: [-4, 4, 0], balanced: [0, 0, 0] }[tactic] || [0, 0, 0];
  return { att: att + t[0], def: def + t[1], mid: mid + t[2], gk };
}

function teamOvr(team, formation = '4-4-2') {
  const l = autoLineup(team, formation);
  return Math.round(l.reduce((s, p) => s + p.ovr, 0) / l.length);
}

/* ==========================================================
   MOTOR DE PARTIDA
   ========================================================== */
function newStats() { return { shots: 0, sot: 0, fouls: 0, yc: 0, rc: 0, corners: 0, poss: 0 }; }

function computeStr(m, side) {
  const s = m.sides[side];
  const fat = p => (p.pos === 'GK' ? 0 : Math.max(0, (p.mins || 0) - 55) * 0.12);
  const st = strength(s.lineup.map(p => ({ ...p, ovr: p.ovr - fat(p) })), s.tactic, s.formation);
  const pen = s.reds * 4, home = side === 'h' ? 1.5 : 0;
  const cb = ((s.team.coach ? s.team.coach.ovr : 70) - 70) * 0.06;
  return { att: st.att + home - pen + cb, def: st.def + home * 0.5 - pen + cb, mid: st.mid + home - pen + cb, gk: st.gk };
}

function createMatch(home, away, o = {}) {
  const mk = (team, form, tac, un, start) => ({ team, formation: form, tactic: tac, lineup: autoLineup(team, form, un, start), reds: 0 });
  const m = {
    sides: {
      h: mk(home, o.hForm || '4-4-2', o.hTac || 'balanced', o.hUn || {}, o.hStart),
      a: mk(away, o.aForm || '4-4-2', o.aTac || 'balanced', o.aUn || {}, o.aStart)
    },
    t: 0, minute: 0, label: '0', score: { h: 0, a: 0 }, events: [], goals: [], reds: [],
    var: o.var !== false, finished: false, halftime: false, focus: { side: 'h', kind: 'mid' },
    stats: { h: newStats(), a: newStats() }, ai: { h: true, a: true }
  };
  ['h', 'a'].forEach(side => {
    const sd = m.sides[side], un = (side === 'h' ? o.hUn : o.aUn) || {}, used = new Set(sd.lineup.map(e => e.id));
    const rest = sd.team.players.filter(p => !un[p.id] && !used.has(p.id)).sort((a, b) => b.ovr - a.ovr);
    const bench = rest.slice(0, 9);
    if (!bench.some(p => p.pos === 'GK')) { const gk = rest.find(p => p.pos === 'GK'); if (gk && bench.length) bench[bench.length - 1] = gk; }
    sd.bench = bench.map(p => mkEntry(p, p.pos, p.ovr));
    sd.subs = 0;
  });
  m.str = { h: computeStr(m, 'h'), a: computeStr(m, 'a') };
  const e1 = ri(1, 3), e2 = ri(2, 5);
  m.timeline = [];
  for (let i = 1; i <= 45; i++) m.timeline.push({ minute: i, label: String(i) });
  for (let i = 1; i <= e1; i++) m.timeline.push({ minute: 45, label: '45+' + i });
  m.halfIdx = m.timeline.length;
  for (let i = 46; i <= 90; i++) m.timeline.push({ minute: i, label: String(i) });
  for (let i = 1; i <= e2; i++) m.timeline.push({ minute: 90, label: '90+' + i });
  addEv(m, 'info', null, 'Apita o árbitro. Começa o jogo!');
  return m;
}

function partAdd(m, id, v) { if (!m.part) m.part = {}; m.part[id] = (m.part[id] || 0) + v; }
function addEv(m, type, side, text, extra = {}) {
  const e = { type, side, min: m.label || '0', text, ...extra };
  m.events.push(e);
  return e;
}

function wpick(arr, wf) {
  const w = arr.map(wf);
  const s = w.reduce((a, b) => a + b, 0);
  if (s <= 0) return arr[0];
  let r = rnd() * s;
  for (let i = 0; i < arr.length; i++) { r -= w[i]; if (r <= 0) return arr[i]; }
  return arr[arr.length - 1];
}
const activeOf = (m, side, excludeId) => m.sides[side].lineup.filter(p => !p.off && p.id !== excludeId);

const VAR_REASONS = [
  { check: 'um possível impedimento', text: 'impedimento na origem da jogada' },
  { check: 'uma possível falta no ataque', text: 'falta do atacante antes do gol' },
  { check: 'um possível toque de mão', text: 'toque de mão na construção do lance' },
  { check: 'a posição do atacante', text: 'atacante em posição irregular' }
];

const TXT = {
  goal: [
    n => `GOOOL! ${n} bate firme e balança as redes!`,
    n => `É GOL! ${n} não perdoa!`,
    n => `Que golaço de ${n}!`,
    n => `${n} aparece livre e finaliza para o fundo do gol!`,
    n => `${n} desvia de cabeça e é gol!`
  ],
  save: [
    (n, g) => `${g} faz grande defesa no chute de ${n}!`,
    (n, g) => `${n} bate cruzado, mas ${g} espalma!`,
    (n, g) => `Quase! ${g} salva o time na finalização de ${n}.`
  ],
  miss: [
    n => `${n} chuta para fora.`,
    n => `${n} finaliza e a bola passa raspando a trave.`,
    n => `${n} isola a bola por cima do gol.`
  ],
  block: [
    n => `Chute de ${n} bloqueado pela zaga. Escanteio.`,
    n => `${n} tenta de longe, a defesa desvia para escanteio.`
  ]
};

function setTactic(m, side, tac) {
  m.sides[side].tactic = tac;
  m.str[side] = computeStr(m, side);
}

function makeSub(m, side, outId, inId) {
  const s = m.sides[side];
  if (s.subs >= 5) return false;
  const oi = s.lineup.findIndex(e => e.id === outId && !e.off), bi = s.bench.findIndex(e => e.id === inId);
  if (oi < 0 || bi < 0) return false;
  const out = s.lineup[oi], inn = s.bench[bi];
  if ((out.pos === 'GK') !== (inn.pos === 'GK')) return false;
  s.lineup[oi] = { id: inn.id, name: inn.name, pos: out.pos, ovr: Math.max(35, inn.pos === out.pos ? inn.ovr : inn.ovr - 8), ref: inn.ref, yc: 0, off: false, mins: 0 };
  s.bench.splice(bi, 1);
  s.subs++;
  m.str[side] = computeStr(m, side);
  addEv(m, 'sub', side, `Substituição no ${s.team.name}: sai ${out.name}, entra ${inn.name}.`, { out: out.name, inn: inn.name });
  return true;
}

function aiSubs(m, side) {
  const s = m.sides[side], o = side === 'h' ? 'a' : 'h';
  if (s.subs >= 5 || !s.bench.length) return;
  const diff = m.score[side] - m.score[o], min = m.minute;
  const cand = s.lineup.filter(p => !p.off && p.pos !== 'GK');
  if (!cand.length) return;
  let out = null, want = null;
  if (diff < 0 && min >= 60) { out = cand.filter(p => p.pos === 'DEF' || p.pos === 'MID').sort((a, b) => a.ovr - b.ovr)[0]; want = ['ATT', 'MID']; }
  else if (diff > 0 && min >= 72) { out = cand.filter(p => p.pos === 'ATT').sort((a, b) => a.ovr - b.ovr)[0]; want = ['DEF', 'MID']; }
  if (!out) {
    const score = p => (p.yc ? 6 : 0) + (p.mins || 0) * 0.08 - p.ovr * 0.05;
    out = cand.slice().sort((a, b) => score(b) - score(a))[0];
    want = [out.pos];
  }
  const inn = out && s.bench.filter(b => want.includes(b.pos) && b.pos !== 'GK').sort((a, b) => b.ovr - a.ovr)[0];
  if (out && inn) makeSub(m, side, out.id, inn.id);
}

function stepMinute(m) {
  if (m.finished) return;
  const tk = m.timeline[m.t++];
  m.minute = tk.minute; m.label = tk.label;
  if (tk.label === String(tk.minute)) {
    ['h', 'a'].forEach(sd => m.sides[sd].lineup.forEach(p => { if (!p.off) p.mins = (p.mins || 0) + 1; }));
    if (tk.minute % 5 === 0) { m.str.h = computeStr(m, 'h'); m.str.a = computeStr(m, 'a'); }
  }
  const S = m.str;
  const pH = clamp(0.5 + (S.h.mid - S.a.mid) * 0.013, 0.25, 0.75);
  const side = rnd() < pH ? 'h' : 'a', opp = side === 'h' ? 'a' : 'h';
  m.stats[side].poss++;
  m.focus = { side, kind: 'mid' };
  const A = S[side], D = S[opp];

  if (rnd() < clamp(0.16 + (A.att - D.def) * 0.004, 0.06, 0.32)) {
    m.stats[side].shots++;
    const shooter = wpick(activeOf(m, side), p => ({ GK: 0, DEF: 0.6, MID: 2.4, ATT: 6 }[p.pos]) * Math.pow(p.ovr / 70, 3));
    partAdd(m, shooter.id, 1);
    if (rnd() < clamp(0.40 + (A.att - D.def) * 0.006, 0.22, 0.65)) {
      m.stats[side].sot++; partAdd(m, shooter.id, 1);
      if (rnd() < clamp(0.30 + (A.att - D.gk) * 0.007, 0.12, 0.55)) {
        let as = null;
        if (rnd() < 0.7) as = wpick(activeOf(m, side, shooter.id), p => ({ GK: 0.1, DEF: 1, MID: 3, ATT: 2.5 }[p.pos]) * Math.pow(p.ovr / 70, 2));
        const review = m.var && rnd() < 0.16;
        const overturn = review && rnd() < 0.4;
        const reason = pick(VAR_REASONS);
        const after = { ...m.score };
        if (!overturn) after[side]++;
        const base = { pid: shooter.id, name: shooter.name, assist: as ? as.name : null };
        if (review) {
          addEv(m, 'var', side, `VAR: revisão do gol de ${shooter.name}. Checando ${overturn ? reason.check : 'o lance'}...`,
            { ...base, kind: 'goal', outcome: overturn ? 'no' : 'ok', reason: reason.text, score: after });
        }
        if (overturn) {
          addEv(m, 'varno', side, `GOL ANULADO! O VAR anula o gol de ${shooter.name}: ${reason.text}.`, { ...base, score: after });
          m.focus = { side, kind: 'shot' };
        } else {
          m.score[side]++;
          m.goals.push({ side, id: shooter.id, name: shooter.name, min: tk.label, assist: as ? as.name : null });
          partAdd(m, shooter.id, 3); if (as) partAdd(m, as.id, 2);
          addEv(m, 'goal', side, pick(TXT.goal)(shooter.name) + (as ? ` Passe de ${as.name}.` : '') + (review ? ' Confirmado pelo VAR.' : ''),
            { ...base, score: after });
          m.focus = { side, kind: 'goal' };
        }
      } else {
        const gk = m.sides[opp].lineup.find(p => p.pos === 'GK' && !p.off);
        addEv(m, 'save', side, pick(TXT.save)(shooter.name, gk ? gk.name : 'O goleiro'));
        m.focus = { side, kind: 'shot' };
      }
    } else if (rnd() < 0.4) {
      m.stats[side].corners++;
      addEv(m, 'miss', side, pick(TXT.block)(shooter.name));
      m.focus = { side, kind: 'shot' };
    } else {
      addEv(m, 'miss', side, pick(TXT.miss)(shooter.name));
      m.focus = { side, kind: 'shot' };
    }
  }

  // Faltas e cartões
  if (rnd() < 0.11) {
    const fs = rnd() < 0.5 ? 'h' : 'a';
    m.stats[fs].fouls++;
    if (rnd() < 0.3) {
      const p = wpick(activeOf(m, fs), q => (q.pos === 'GK' ? 0.1 : 1));
      const direct = rnd() < 0.06;
      let downgrade = false;
      if (direct && m.var && p.yc < 1 && rnd() < 0.35) {
        downgrade = rnd() < 0.4;
        addEv(m, 'var', fs, `VAR: revisão do cartão vermelho para ${p.name}...`,
          { kind: 'card', outcome: downgrade ? 'no' : 'ok', reason: downgrade ? 'lance sem intensidade para expulsão' : 'jogada violenta', pid: p.id, name: p.name, assist: null, score: { ...m.score } });
      }
      if ((direct && !downgrade) || p.yc >= 1) {
        p.off = true; m.sides[fs].reds++; m.stats[fs].rc++;
        m.reds.push({ side: fs, id: p.id });
        m.str[fs] = computeStr(m, fs);
        addEv(m, 'red', fs, direct ? `CARTÃO VERMELHO! ${p.name} é expulso!` : `Segundo amarelo! ${p.name} está fora do jogo.`);
      } else {
        p.yc = 1; m.stats[fs].yc++;
        addEv(m, 'yellow', fs, downgrade ? `O VAR rebaixa a decisão: cartão amarelo para ${p.name}.` : `Cartão amarelo para ${p.name}.`);
      }
    }
  }

  // Técnico "automático" ajusta a tática no fim do jogo
  if (tk.label === String(tk.minute)) {
    for (const s of ['h', 'a']) {
      if (!m.ai[s]) continue;
      const o = s === 'h' ? 'a' : 'h', diff = m.score[s] - m.score[o], tac = m.sides[s].tactic;
      if (m.minute >= 70 && diff < 0 && tac !== 'attack') setTactic(m, s, 'attack');
      else if (m.minute >= 78 && diff > 0 && tac !== 'defense' && rnd() < 0.3) setTactic(m, s, 'defense');
    }
  }

  if (tk.label === String(tk.minute) && [46, 56, 64, 70, 76, 82, 87].includes(tk.minute)) {
    for (const sd of ['h', 'a']) {
      if (!m.ai[sd]) continue;
      if (rnd() < (tk.minute === 46 ? 0.35 : 0.75)) aiSubs(m, sd);
      if ((tk.minute === 64 || tk.minute === 76) && rnd() < 0.4) aiSubs(m, sd);
    }
  }
  if (m.t === m.halfIdx) {
    addEv(m, 'info', null, `Fim do primeiro tempo: ${m.sides.h.team.short} ${m.score.h} x ${m.score.a} ${m.sides.a.team.short}.`);
    m.halftime = true;
  }
  if (m.t >= m.timeline.length) {
    addEv(m, 'info', null, `Fim de jogo: ${m.sides.h.team.short} ${m.score.h} x ${m.score.a} ${m.sides.a.team.short}.`);
    m.finished = true;
  }
}

const simulateAll = m => { while (!m.finished) stepMinute(m); return m; };

/* ==========================================================
   NAVEGAÇÃO
   ========================================================== */
let current = 'menu';
function show(name) {
  current = name;
  $$('.screen').forEach(s => s.classList.toggle('active', s.id === 'screen-' + name));
  $('#btn-home').classList.toggle('hidden', name === 'menu');
  window.scrollTo({ top: 0 });
}

function renderCurrent() {
  switch (current) {
    case 'menu': renderMenu(); break;
    case 'friendly': renderFriendly(); break;
    case 'edit': renderEdit(); break;
    case 'online': renderOnline(); break;
    case 'pcareer': renderPC(); break;
    case 'career-new': renderCareerNew(); break;
    case 'career': if (career) renderCareer(); break;
    case 'season': if (career) { if (career.fired) renderFired(); else if (career.stage) renderSeasonEnd(); } break;
    case 'match': if (M) { updateMatchUI(); renderMatchTactics(); if (!$('#subs-panel').classList.contains('hidden')) renderSubs(); } break;
    default: break;
  }
}

/* ==========================================================
   MENU
   ========================================================== */
function renderMenu() {
  const c = career, p = (typeof pc !== 'undefined') ? pc : null;
  const careerDesc = c
    ? `Continue: ${esc(CT(c, c.teamId).name)} • Temporada ${c.season}`
    : 'Comande um clube em ligas ou na Champions e na Europa League, escolha a tática e suba na tabela.';
  const pDesc = p && p.p
    ? `Continue: ${esc(p.p.name)} • ${esc((teamById(p.teamId) || { name: '' }).name)} • Temporada ${p.season}`
    : 'Crie seu jogador, escolha um clube e dispute a vaga: quem decide se você joga é o treinador.';
  const card = (cls, ico, act, title, desc) => `
      <button class="mode ${cls}" data-act="${act}">
        <span class="ico">${ico}</span>
        <span><h3>${title}</h3><p>${desc}</p></span>
        <span class="go">›</span>
      </button>`;
  $('#screen-menu').innerHTML = `
    <div class="hero2">
      <div class="pitch-hero" aria-hidden="true">
        <div class="pl-line mid"></div><div class="pl-line circle"></div><div class="pl-line box l"></div><div class="pl-line box r"></div>
        <div class="blades"></div>
      </div>
      <svg class="ball" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#fff" stroke="#1b2142" stroke-width="3"/><path d="M50 30l17 12-6 20H39l-6-20z" fill="#1b2142"/><path d="M50 30V8M67 42l22-8M61 62l12 20M39 62L27 82M33 42L11 34" stroke="#1b2142" stroke-width="3" fill="none"/></svg>
      <div class="hero-txt">
        <span class="k27">2K27</span>
        <h2>Manager<br>Mode</h2>
        <p>Simulador de futebol com jogo ao vivo. Escolha como quer jogar.</p>
      </div>
    </div>
    <div class="modes">
      ${card('', '⚽', 'go-friendly', 'Modo Amistoso', 'Escolha dois times, a formação e a tática. Assista ao jogo ou veja só o resultado.')}
      ${card('career', '🏆', c ? 'go-career-continue' : 'go-career-new', 'Modo Carreira', careerDesc)}
      ${card('player', '🧑‍🎓', 'go-pcareer', 'Carreira Jogador', pDesc)}
      ${card('online', '🌐', 'go-online', 'Modo Online', 'Crie uma sala e passe o código, ou entre na sala de um amigo para jogar ao vivo.')}
      ${card('edit', '✏️', 'go-edit', 'Modo Editar', 'Mude nomes, cores e jogadores dos times. Exporte e importe seus elencos.')}
    </div>
    ${c ? '<div class="menu-sub"><button class="btn ghost" data-act="c-delete">Apagar carreira salva</button><button class="btn ghost" data-act="go-career-new">Começar nova carreira</button></div>' : ''}
    <div class="lang-row"><span class="muted">Idioma</span>
      <div class="opt-group" style="margin:0">${Object.entries(LANGS).map(([k, n]) => `<button class="opt ${LANG === k ? 'on' : ''}" data-act="set-lang" data-v="${k}">${n}</button>`).join('')}</div></div>`;
}

/* ==========================================================
   PARTIDA AO VIVO (UI compartilhada)
   ========================================================== */
let M = null;
const SPEED_MS = { 1: 520, 2: 260, 5: 110, 10: 45 };
const GOAL_PAUSE = { 1: 1300, 2: 800, 5: 350, 10: 0 };
const ICON = { sub: '🔁', goal: '⚽', save: '🧤', miss: '•', yellow: '🟨', red: '🟥', info: '🎙️', var: '🖥️', varno: '❌' };
let animOn = store.get('gdp_anim') !== false;

function startMatchUI(m, opt) {
  abortMatch();
  M = { m, control: opt.control, onFinish: opt.onFinish, speed: opt.speed || 2, paused: false, shown: 0, timer: null, ended: false, online: !!opt.online, htWait: false, subSide: null, subOut: null, wasPaused: false, overlay: false, ovT: null, ball: { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 } };
  m.ai = opt.noAI ? { h: false, a: false } : { h: !opt.control.includes('h'), a: !opt.control.includes('a') };
  $('#match-title').textContent = opt.title || 'Partida';
  $('#feed').innerHTML = '';
  $('#match-end').classList.add('hidden');
  $('#halftime').classList.add('hidden');
  $('#halftime').textContent = 'Intervalo. Ajuste a tática e toque em ▶ para começar o segundo tempo.';
  $('#overlay').classList.add('hidden');
  $('#subs-panel').classList.add('hidden');
  $('[data-act="m-skip"]').classList.toggle('hidden', !!opt.online);
  setAnimBtn();
  $('.controls').classList.remove('hidden');
  renderMatchTeams();
  renderMatchTactics();
  setSpeedBtns();
  setPauseBtn();
  flushEvents();
  updateMatchUI();
  show('match');
  if (opt.instant) {
    simulateAll(m);
    flushEvents(); updateMatchUI(); endMatchUI();
  } else {
    M.timer = setTimeout(loopTick, 700);
  }
}

function abortMatch() {
  RNG = Math.random;
  if (M) { clearTimeout(M.timer); clearTimeout(M.ovT); }
  const o = $('#overlay'); if (o) { o.classList.add('hidden'); o.innerHTML = ''; }
  M = null;
}

function schedule(d) {
  if (M && !M.paused && !M.ended) M.timer = setTimeout(loopTick, d);
}

function loopTick() {
  if (!M || M.paused || M.ended || M.overlay) return;
  const m = M.m;
  stepMinute(m);
  const pend = m.events.slice(M.shown);
  const anim = pend.find(e => e.type === 'var') || pend.find(e => e.type === 'goal');
  const proceed = () => {
    if (!M) return;
    M.overlay = false;
    const fresh = flushEvents();
    updateMatchUI();
    if (m.finished) { endMatchUI(); return; }
    if (m.halftime) {
      m.halftime = false; M.paused = true; setPauseBtn();
      if (M.online) netHalftimeUI(); else $('#halftime').classList.remove('hidden');
      return;
    }
    let d = SPEED_MS[M.speed];
    if (anim && animOn && M.speed < 10) d = 250;
    else if (fresh.some(e => e.type === 'goal')) d += GOAL_PAUSE[M.speed];
    schedule(d);
  };
  if (anim && animOn && M.speed < 10) { M.overlay = true; playOverlay(anim, proceed); }
  else proceed();
}

/* ----- Animações de gol e VAR ----- */
const initials = n => {
  const p = String(n).trim().split(/\s+/).filter(Boolean);
  return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
};
function faceHTML(name, team, photo, cls = '') {
  const src = photoSrc(photo);
  const img = src ? `<img src="${esc(src)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '';
  return `<span class="avatar ${cls}" style="--c1:${esc(team.c1)};--c2:${esc(team.c2)}"><b>${esc(initials(name))}</b>${img}</span>`;
}
function avatarHTML(name, team, pid, cls = '') {
  const p = team.players.find(x => x.id === pid);
  return faceHTML(name, team, p && p.photo, cls);
}
const coachFace = (t, cls = '') => faceHTML(t.coach.name, t, t.coach.photo, cls);
function scoreLine(m, sc) {
  return `<div class="ov-score">${badge(m.sides.h.team)}<b>${sc.h}</b><i>x</i><b>${sc.a}</b>${badge(m.sides.a.team)}</div>`;
}
function confetti(t) {
  const cols = [t.c1, t.c2, '#ffc83d', '#ffffff'];
  return Array.from({ length: 28 }, (_, i) =>
    `<i style="left:${Math.random() * 100}%;background:${cols[i % 4]};animation-delay:${(Math.random() * 0.6).toFixed(2)}s;animation-duration:${(1.6 + Math.random()).toFixed(2)}s"></i>`).join('');
}
function goalHTML(ev, tag) {
  const m = M.m, t = m.sides[ev.side].team;
  return `<div class="ov goal" style="--c1:${esc(t.c1)};--c2:${esc(t.c2)}">
    <div class="confetti">${confetti(t)}</div>
    <div class="ov-title">GOOOL!</div>
    <div class="ov-card">${avatarHTML(ev.name, t, ev.pid, 'lg')}<div class="ov-who"><strong>${esc(ev.name)}</strong><span>${esc(t.name)} • ${esc(ev.min)}'</span>${ev.assist ? `<small>Assistência: ${esc(ev.assist)}</small>` : ''}</div></div>
    ${scoreLine(m, ev.score)}${tag ? `<div class="ov-tag ok">${tag}</div>` : ''}</div>`;
}
function varStages(ev) {
  const m = M.m, t = m.sides[ev.side].team, isGoal = ev.kind === 'goal';
  const check = `<div class="ov var"><div class="var-badge">VAR</div><div class="ov-title sm">Revisão em andamento</div>
    <p>${isGoal ? `Possível gol de ${esc(ev.name)}. Checando o lance…` : `Checando a expulsão de ${esc(ev.name)}…`}</p>
    <div class="var-scan"><i></i></div></div>`;
  const res = (cls, title, icon, text) => `<div class="ov varno ${cls}"><div class="ov-title">${title}</div>
    <div class="ov-card">${avatarHTML(ev.name, t, ev.pid, 'lg')}<div class="ov-who"><strong>${icon} ${esc(ev.name)}</strong><span>${esc(t.name)}</span><small>${esc(text)}</small></div></div>${scoreLine(m, ev.score)}</div>`;
  let result;
  if (isGoal && ev.outcome === 'ok') result = { html: goalHTML({ ...ev, min: m.label }, 'Gol confirmado pelo VAR'), ms: 2600 };
  else if (isGoal) result = { html: res('no', 'GOL ANULADO', '❌', ev.reason), ms: 2600 };
  else if (ev.outcome === 'ok') result = { html: res('no', 'VERMELHO MANTIDO', '🟥', ev.reason), ms: 2200 };
  else result = { html: res('ok', 'VERMELHO CANCELADO', '🟨', 'Vira cartão amarelo: ' + ev.reason), ms: 2200 };
  return [{ html: check, ms: 2400 }, result];
}
function playOverlay(ev, done) {
  const o = $('#overlay'), sc = M.speed >= 5 ? 0.6 : 1;
  const stages = ev.type === 'goal' ? [{ html: goalHTML(ev), ms: 2700 }] : varStages(ev);
  let i = 0;
  const finish = () => { clearTimeout(M && M.ovT); o.classList.add('hidden'); o.innerHTML = ''; o.onclick = null; done(); };
  const next = () => {
    if (!M) return;
    clearTimeout(M.ovT);
    if (i >= stages.length) { finish(); return; }
    const st = stages[i++];
    o.innerHTML = st.html;
    M.ovT = setTimeout(next, st.ms * sc);
  };
  o.classList.remove('hidden');
  o.onclick = next;
  next();
}
function hideOverlay() {
  if (M) { clearTimeout(M.ovT); M.overlay = false; }
  const o = $('#overlay'); o.classList.add('hidden'); o.innerHTML = ''; o.onclick = null;
}
function setAnimBtn() { const b = $('#btn-anim'); if (b) b.textContent = animOn ? '🎬 Animações: sim' : '🎬 Animações: não'; }

function flushEvents() {
  if (!M) return [];
  const m = M.m, fresh = m.events.slice(M.shown);
  M.shown = m.events.length;
  const feed = $('#feed');
  fresh.forEach(e => {
    const color = e.side ? m.sides[e.side].team.c1 : 'transparent';
    feed.insertAdjacentHTML('afterbegin',
      `<li class="ev ${e.type}" style="border-left-color:${e.type === 'goal' || e.type === 'yellow' || e.type === 'red' ? '' : color}"><b>${esc(e.min)}'</b><span>${ICON[e.type] || ''} ${esc(e.text)}</span></li>`);
  });
  return fresh;
}

function renderMatchTeams() {
  const m = M.m;
  ['h', 'a'].forEach(s => {
    const t = m.sides[s].team;
    $('#sb-' + s).innerHTML = `${badge(t, true)}<strong>${esc(t.name)}</strong><div class="sb-goals" id="goals-${s}"></div>`;
  });
}

function updateMatchUI() {
  if (!M) return;
  const m = M.m;
  $('#sc-h').textContent = m.score.h;
  $('#sc-a').textContent = m.score.a;
  $('#clock').textContent = m.finished ? 'Fim de jogo' : m.label + "'";
  ['h', 'a'].forEach(s => {
    $('#goals-' + s).innerHTML = m.goals.filter(g => g.side === s).map(g => `⚽ ${esc(g.name)} ${esc(g.min)}'`).join('<br>');
  });
  const st = m.stats, tot = st.h.poss + st.a.poss || 1;
  const ph = Math.round(st.h.poss / tot * 100);
  const row = (name, h, a) => {
    const t = h + a;
    const w = t ? Math.round(h / t * 100) : 50;
    return `<div class="st-row"><span>${h}</span><div class="nm">${name}<div class="dual"><i style="width:${w}%"></i><i style="width:${100 - w}%"></i></div></div><span>${a}</span></div>`;
  };
  $('#mstats').innerHTML = `
    <div class="st-row"><span>${ph}%</span><div class="nm">Posse de bola<div class="dual"><i style="width:${ph}%"></i><i style="width:${100 - ph}%"></i></div></div><span>${100 - ph}%</span></div>
    ${row('Finalizações', st.h.shots, st.a.shots)}
    ${row('No alvo', st.h.sot, st.a.sot)}
    ${row('Escanteios', st.h.corners, st.a.corners)}
    ${row('Faltas', st.h.fouls, st.a.fouls)}
    ${row('Amarelos', st.h.yc, st.a.yc)}
    ${row('Vermelhos', st.h.rc, st.a.rc)}`;
  // alvo da bola no campo
  const f = m.focus, dir = f.side === 'h' ? 1 : -1, b = M.ball;
  if (f.kind === 'goal') { b.tx = f.side === 'h' ? 0.985 : 0.015; b.ty = 0.5 + (Math.random() - 0.5) * 0.12; }
  else if (f.kind === 'shot') { b.tx = f.side === 'h' ? 0.88 : 0.12; b.ty = 0.3 + Math.random() * 0.4; }
  else { b.tx = 0.5 + dir * Math.random() * 0.24; b.ty = 0.15 + Math.random() * 0.7; }
}

function renderMatchTactics() {
  const m = M.m;
  if (M.online && !M.htWait) { $('#match-tactics').innerHTML = ''; return; }
  $('#match-tactics').innerHTML = M.control.map(s => {
    const side = m.sides[s];
    return `<div class="tac-row">${badge(side.team)}<span class="muted">Tática</span>
      <div class="seg-group">${Object.entries(TACTICS).map(([k, v]) =>
        `<button class="seg ${side.tactic === k ? 'on' : ''}" data-act="m-tac" data-side="${s}" data-v="${k}">${v}</button>`).join('')}</div></div>`;
  }).join('');
}

function setSpeedBtns() {
  $$('#speed-btns .seg').forEach(b => b.classList.toggle('on', +b.dataset.v === M.speed));
}
function setPauseBtn() {
  $('#btn-pause').textContent = M && M.paused ? '▶' : '⏸';
}

function endMatchUI() {
  if (!M) return;
  $('#subs-panel').classList.add('hidden');
  RNG = Math.random;
  clearTimeout(M.timer); hideOverlay();
  M.ended = true;
  const m = M.m;
  $('#halftime').classList.add('hidden');
  $('.controls').classList.add('hidden');
  $('#match-tactics').innerHTML = '';
  $('#match-end-text').textContent = `${m.sides.h.team.short} ${m.score.h} x ${m.score.a} ${m.sides.a.team.short}`;
  $('#match-end').classList.remove('hidden');
}

/* ----- Campo (canvas) ----- */
function drawPitch(ts) {
  const cv = $('#pitch');
  if (!cv || current !== 'match') return;
  const g = cv.getContext('2d'), W = cv.width, H = cv.height, mg = 26;
  for (let i = 0; i < 12; i++) { g.fillStyle = i % 2 ? '#1f7a3a' : '#1b6e34'; g.fillRect(i * W / 12, 0, W / 12 + 1, H); }
  g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 2;
  g.strokeRect(mg, mg, W - 2 * mg, H - 2 * mg);
  g.beginPath(); g.moveTo(W / 2, mg); g.lineTo(W / 2, H - mg); g.stroke();
  g.beginPath(); g.arc(W / 2, H / 2, H * 0.14, 0, Math.PI * 2); g.stroke();
  const bw = W * 0.14, bh = H * 0.54, sw = W * 0.05, sh = H * 0.26;
  g.strokeRect(mg, (H - bh) / 2, bw, bh); g.strokeRect(W - mg - bw, (H - bh) / 2, bw, bh);
  g.strokeRect(mg, (H - sh) / 2, sw, sh); g.strokeRect(W - mg - sw, (H - sh) / 2, sw, sh);
  g.fillStyle = 'rgba(255,255,255,.8)';
  g.fillRect(mg - 8, H / 2 - 24, 8, 48); g.fillRect(W - mg, H / 2 - 24, 8, 48);
  if (!M) return;

  const b = M.ball;
  b.x += (b.tx - b.x) * 0.07; b.y += (b.ty - b.y) * 0.07;
  const X = x => mg + x * (W - 2 * mg), Y = y => mg + y * (H - 2 * mg);
  let idx = 0;
  for (const side of ['h', 'a']) {
    const s = M.m.sides[side], f = FORMATIONS[s.formation] || [4, 4, 2];
    const lines = [{ n: 1, x: 0.05, k: 0.25 }, { n: f[0], x: 0.2, k: 0.5 }, { n: f[1], x: 0.42, k: 0.8 }, { n: f[2], x: 0.64, k: 1 }];
    lines.forEach((L, li) => {
      for (let i = 0; i < L.n; i++) {
        const base = side === 'a' ? 1 - L.x : L.x;
        const x = clamp(base + (b.x - 0.5) * 0.28 * L.k + Math.sin(ts / 900 + idx * 1.7) * 0.01, 0.03, 0.97);
        const y = clamp(0.1 + 0.8 * (i + 1) / (L.n + 1) + (b.y - 0.5) * 0.1 * L.k + Math.cos(ts / 1100 + idx * 2.3) * 0.012, 0.04, 0.96);
        g.beginPath(); g.arc(X(x), Y(y), 11, 0, Math.PI * 2);
        g.fillStyle = li === 0 ? '#ffd23f' : s.team.c1; g.fill();
        g.lineWidth = 3; g.strokeStyle = li === 0 ? '#222' : s.team.c2; g.stroke();
        idx++;
      }
    });
  }
  g.beginPath(); g.arc(X(b.x) + 2, Y(b.y) + 3, 8, 0, Math.PI * 2); g.fillStyle = 'rgba(0,0,0,.3)'; g.fill();
  g.beginPath(); g.arc(X(b.x), Y(b.y), 8, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
  g.lineWidth = 2; g.strokeStyle = '#111'; g.stroke();
}
function frame(ts) { drawPitch(ts); requestAnimationFrame(frame); }

/* ==========================================================
   MODO AMISTOSO
   ========================================================== */
let fr = { var: true, h: null, a: null, hForm: '4-4-2', hTac: 'balanced', aForm: '4-4-2', aTac: 'balanced', last: '' };

function barsHTML(team, form, tac) {
  const s = strength(autoLineup(team, form), tac, form);
  const bar = (n, v) => `<div class="bar-row"><span>${n}</span><div class="track"><i style="width:${clamp((v - 40) / 50 * 100, 4, 100)}%"></i></div><span>${Math.round(v)}</span></div>`;
  return `<div class="bars">${bar('Ataque', s.att)}${bar('Meio', s.mid)}${bar('Defesa', s.def)}</div>`;
}

function teamOptions(sel) {
  const opt = x => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`;
  const grp = (label, list) => list.length ? `<optgroup label="${label}">${list.map(opt).join('')}</optgroup>` : '';
  return grp('Brasil', db.teams.filter(t => t.reg === 'BR')) + grp('Europa', db.teams.filter(t => t.reg === 'EU')) + grp('Outros', db.teams.filter(t => t.reg !== 'BR' && t.reg !== 'EU'));
}

function sidePanel(k, label) {
  const t = teamById(fr[k]);
  return `<div class="card team-side">
    <div class="who">${badge(t, true)}<div><span class="muted">${label}</span><br><strong>${esc(t.name)}</strong></div></div>
    <label class="f">Time<select data-fr="${k}">${teamOptions(fr[k])}</select></label>
    <div class="muted">Overall do time: <b style="color:var(--chalk)">${teamOvr(t, fr[k + 'Form'])}</b></div>
    <div class="muted">Treinador: <b style="color:var(--chalk)">${esc(t.coach.name)}</b> (nível ${t.coach.ovr})</div>
    ${barsHTML(t, fr[k + 'Form'], fr[k + 'Tac'])}
    <div class="grid-2">
      <label class="f">Formação<select data-fr="${k}Form">${AI_FORMS.map(f => `<option ${f === fr[k + 'Form'] ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
      <label class="f">Tática<select data-fr="${k}Tac">${Object.entries(TACTICS).map(([v, n]) => `<option value="${v}" ${v === fr[k + 'Tac'] ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    </div>
  </div>`;
}

function applyCoach(k) {
  const t = teamById(fr[k]);
  if (t && t.coach) { fr[k + 'Form'] = t.coach.form; fr[k + 'Tac'] = t.coach.style; }
}

function renderFriendly() {
  const T = db.teams;
  if (!teamById(fr.h)) { fr.h = T[0].id; applyCoach('h'); }
  if (!teamById(fr.a) || fr.a === fr.h) { fr.a = (T.find(t => t.id !== fr.h) || T[0]).id; applyCoach('a'); }
  $('#screen-friendly').innerHTML = `
    <div class="panel-head"><h2>Modo Amistoso</h2><p>Monte o confronto. Os times vêm do Modo Editar, então os seus ajustes valem aqui.</p></div>
    <div class="grid-2">${sidePanel('h', 'Mandante')}${sidePanel('a', 'Visitante')}</div>
    <label class="check"><input type="checkbox" data-fr="var" ${fr.var ? 'checked' : ''}> VAR ligado (revisa gols e expulsões)</label>
    <div class="btn-row">
      <button class="btn primary" data-act="fr-start">Iniciar partida</button>
      <button class="btn" data-act="fr-instant">Só o resultado</button>
      <button class="btn ghost" data-act="fr-swap">Inverter mando</button>
      <button class="btn ghost" data-act="fr-random">Sortear confronto</button>
    </div>
    ${fr.last ? `<p class="muted" style="margin-top:14px">Último amistoso: <b style="color:var(--chalk)">${esc(fr.last)}</b></p>` : ''}`;
}

function startFriendly(instant) {
  const h = teamById(fr.h), a = teamById(fr.a);
  const m = createMatch(h, a, { var: fr.var, hForm: fr.hForm, hTac: fr.hTac, aForm: fr.aForm, aTac: fr.aTac });
  startMatchUI(m, {
    control: ['h', 'a'], title: 'Amistoso', instant,
    onFinish: () => {
      fr.last = `${h.name} ${m.score.h} x ${m.score.a} ${a.name}`;
      renderFriendly(); show('friendly');
    }
  });
}

/* ==========================================================
   MODO EDITAR
   ========================================================== */
let ed = { id: null };
const curEdit = () => teamById(ed.id);

function editListHTML() {
  return db.teams.map(t => `<button class="edit-chip ${t.id === ed.id ? 'on' : ''}" data-act="ed-pick" data-id="${t.id}">${badge(t)}<span>${esc(t.name)}</span></button>`).join('')
    + `<button class="btn ghost small" data-act="ed-new">+ Novo time</button>`;
}

function playerRowsHTML(t) {
  return t.players.map(p => `<div class="prow" data-pid="${p.id}">
    <button class="pthumb" data-act="ed-photo" data-id="${p.id}" title="Escolher foto" aria-label="Escolher foto de ${esc(p.name)}">${avatarHTML(p.name, t, p.id)}</button>
    <input type="text" data-pl="name" value="${esc(p.name)}" maxlength="24" placeholder="Nome do jogador" aria-label="Nome do jogador">
    <label class="pf pf-pos"><span>Posição</span><select data-pl="pos">${POS.map(x => `<option value="${x}" ${x === p.pos ? 'selected' : ''}>${POS_LABEL[x]}</option>`).join('')}</select></label>
    <label class="pf pf-ovr"><span>Overall</span><input type="number" inputmode="numeric" data-pl="ovr" min="40" max="99" value="${p.ovr}"></label>
    <button class="icon" data-act="ed-del-player" data-id="${p.id}" title="Remover jogador" aria-label="Remover jogador">✕</button>
  </div>`).join('');
}

function renderEdit() {
  if (!teamById(ed.id)) ed.id = db.teams[0].id;
  const t = curEdit();
  $('#screen-edit').innerHTML = `
    <div class="panel-head"><h2>Modo Editar</h2><p>Mude times, cores e jogadores. Tudo é salvo automaticamente neste navegador. Carreiras já iniciadas mantêm uma cópia própria dos times.</p></div>
    <div class="edit-layout">
      <aside class="edit-list" id="edit-list">${editListHTML()}</aside>
      <div>
        <div class="card">
          <h3>Importar do FotMob</h3>
          <p class="muted">Cole o link da aba "Equipe" do time no FotMob (exemplo: fotmob.com/teams/8514/squad/santos). O jogo traz o nome do treinador e o elenco. As fotos você coloca depois, só dos principais.</p>
          <label class="f" style="margin-top:10px">Link do time<input type="url" id="fm-url" inputmode="url" placeholder="https://www.fotmob.com/teams/8514/squad/santos"></label>
          <div class="grid-2" style="margin-top:10px">
            <label class="f">Jogadores<select id="fm-count"><option value="22">Só os principais (22)</option><option value="99">Todos do elenco</option></select></label>
            <label class="f">Nível base: <b id="fm-lvl-v" style="color:var(--chalk)">72</b> (usado se não vier valor de mercado)<input type="range" id="fm-lvl" min="55" max="90" value="72"></label>
          </div>
          <label class="check"><input type="checkbox" id="fm-photos" checked> Trazer as fotos do FotMob (jogadores e treinador)</label>
          <label class="check"><input type="checkbox" id="fm-offline" checked> Salvar as fotos no aparelho (para jogar sem internet)</label>
          <div class="btn-row">
            <button class="btn primary" data-act="fm-update">Atualizar este time</button>
            <button class="btn" data-act="fm-new">Criar como novo time</button>
            <button class="btn ghost" data-act="fm-paste-toggle">Colar texto da página</button>
          </div>
          <div id="fm-paste" class="hidden">
            <p class="muted" style="margin-top:12px">Se o link não funcionar, abra a aba "Equipe" no FotMob, copie o texto da página e cole aqui.</p>
            <textarea id="fm-text" rows="6" placeholder="Técnico&#10;Cuca&#10;Brasil&#10;63&#10;Goleiros&#10;Diógenes&#10;Brasil&#10;1&#10;25 ..."></textarea>
            <div class="btn-row" style="margin-top:8px">
              <button class="btn primary" data-act="fm-update-text">Atualizar este time com o texto</button>
              <button class="btn" data-act="fm-new-text">Criar novo time com o texto</button>
            </div>
          </div>
          <p id="fm-status" class="muted" role="status" style="margin-top:10px"></p>
          <p class="muted" style="font-size:12px;margin-top:4px">A busca por link usa um serviço intermediário gratuito (allorigins ou corsproxy), porque o FotMob bloqueia o acesso direto pelo navegador. As fotos vêm do FotMob (só pelo link). Com "Salvar no aparelho" elas ficam guardadas e aparecem sem internet; se algum jogador ficar só com as iniciais, use "Baixar fotos deste time". Fotos que você enviou e suas edições são mantidas ao atualizar.</p>
        </div>
        <div class="card">
          <h3>Fotos para jogar offline</h3>
          <p class="muted">Guarde as fotos no aparelho para aparecerem sem internet. Você também pode salvar todas num arquivo e importar depois, por exemplo ao reinstalar o app ou trocar de celular.</p>
          <div class="btn-row">
            <button class="btn" data-act="ph-team">Baixar fotos deste time</button>
            <button class="btn" data-act="ph-all">Baixar fotos de todos os times</button>
          </div>
          <div class="btn-row">
            <button class="btn primary" data-act="ph-export">Exportar fotos (arquivo)</button>
            <button class="btn" data-act="ph-import">Importar fotos (arquivo)</button>
          </div>
          <p id="ph-status" class="muted" role="status" style="margin-top:10px"></p>
          <p class="muted" style="font-size:12px;margin-top:4px">O arquivo guarda a imagem de cada jogador e treinador pelo nome, então vale para qualquer time, mesmo que ele mude de clube. Aceita também um arquivo só com links ({"Nome": "URL"}).</p>
        </div>
        <div class="card">
          <div class="edit-fields">
            <label class="f wide">Nome do time<input type="text" data-edit="name" value="${esc(t.name)}" maxlength="26"></label>
            <label class="f">Sigla<input type="text" data-edit="short" value="${esc(t.short)}" maxlength="3"></label>
            <label class="f">Cor principal<input type="color" data-edit="c1" value="${hexOk(t.c1, '#ffffff')}"></label>
            <label class="f">Cor secundária<input type="color" data-edit="c2" value="${hexOk(t.c2, '#000000')}"></label>
          </div>
          <p style="margin-top:12px">Overall do time: <b id="ed-ovr">${teamOvr(t)}</b></p>
          ${t.src === 'ref' ? '<p class="muted" style="margin-top:6px">Elenco de referência: nomes e overall estimados, ainda não conferidos no FotMob. Corrija o que precisar.</p>' : ''}
          <div class="btn-row" style="margin-top:10px">
            <button class="btn danger" data-act="ed-delete">Excluir time</button>
          </div>
        </div>
        <div class="card">
          <h3>Treinador</h3>
          <div class="coach-head">
            <button class="pthumb" data-act="ed-coach-photo" title="Enviar foto do treinador" aria-label="Enviar foto do treinador">${coachFace(t, 'md')}</button>
            <div><p class="muted">Toque na foto para enviar a imagem do treinador. Sem foto, aparecem as iniciais.</p>
            ${t.coach.photo ? '<button class="btn ghost small" data-act="ed-coach-photo-clear" style="margin-top:6px">Remover foto</button>' : ''}</div>
          </div>
          <div class="edit-fields">
            <label class="f wide">Nome do treinador<input type="text" data-coach="name" value="${esc(t.coach.name)}" maxlength="26"></label>
            <label class="f">Nível<input type="number" inputmode="numeric" data-coach="ovr" min="40" max="99" value="${t.coach.ovr}"></label>
            <label class="f">Formação<select data-coach="form">${AI_FORMS.map(f => `<option ${f === t.coach.form ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
            <label class="f">Estilo<select data-coach="style">${Object.entries(TACTICS).map(([v, n]) => `<option value="${v}" ${v === t.coach.style ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          </div>
          <p class="muted" style="margin-top:8px">O nível dá um pequeno bônus ao time (de -1,5 a +1,5). Formação e estilo valem quando a CPU comanda o time e como padrão no Amistoso.${t.src === 'ref' ? ' Treinador de referência, ainda não conferido.' : ''}</p>
        </div>
        <div class="card">
          <h3>Jogadores (${t.players.length})</h3>
          <p class="muted" style="margin-bottom:8px">Toque no círculo para enviar uma foto do jogador. Sem foto, aparecem as iniciais.</p>
          <div id="ed-players">${playerRowsHTML(t)}</div>
          <button class="btn ghost small" data-act="ed-add-player">+ Jogador</button>
        </div>
        <div class="btn-row">
          <button class="btn" data-act="ed-export">Exportar times (JSON)</button>
          <button class="btn" data-act="ed-import">Importar times</button>
          <button class="btn ghost" data-act="ed-photo-clear">Remover fotos deste time (inclui treinador)</button>
          <button class="btn danger" data-act="ed-reset">Restaurar times originais</button>
        </div>
      </div>
    </div>`;
}

function refreshEditMeta() {
  const t = curEdit();
  $('#edit-list').innerHTML = editListHTML();
  const o = $('#ed-ovr'); if (o) o.textContent = teamOvr(t);
}

const okPhoto = u => typeof u === 'string' && u.length < 300000 && (u.startsWith('data:image/') || /^https?:\/\//.test(u));
const normName = n => String(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

function sanitizeTeams(arr) {
  if (!Array.isArray(arr)) return null;
  const out = [];
  arr.forEach((t, i) => {
    if (!t || typeof t.name !== 'string' || !Array.isArray(t.players)) return;
    const players = t.players.filter(p => p && typeof p.name === 'string' && POS.includes(p.pos))
      .map(p => ({ id: uid(), name: String(p.name).slice(0, 24), pos: p.pos, ovr: clamp(parseInt(p.ovr) || 50, 40, 99), ...(okPhoto(p.photo) ? { photo: p.photo } : {}) }));
    if (players.length < 11) return;
    out.push({
      id: 't' + Date.now().toString(36) + i, name: t.name.slice(0, 26),
      short: String(t.short || t.name).slice(0, 3).toUpperCase(),
      ...(t.reg === 'BR' || t.reg === 'EU' ? { reg: t.reg } : {}), ...(t.src === 'fotmob' || t.src === 'ref' ? { src: t.src } : {}),
      c1: hexOk(t.c1, '#ffffff'), c2: hexOk(t.c2, '#000000'), players,
      ...(t.coach && typeof t.coach.name === 'string' ? { coach: { name: String(t.coach.name).slice(0, 26), ovr: t.coach.ovr, form: t.coach.form, style: t.coach.style, ...(okPhoto(t.coach.photo) ? { photo: t.coach.photo } : {}) } } : {})
    });
  });
  return out.length >= 2 ? out : null;
}

/* ==========================================================
   MODO CARREIRA
   ========================================================== */
let scorerFilter = 'all';
let career = null, careerTab = 'home', cn = { comp: 'liga', teamId: null, manager: '', pool: 'all', size: 12, coachMode: 'mine', coachTeam: null, coachPicked: false, style: 'balanced', form: '4-4-2' };
const CT = (c, id) => c.teams.find(t => t.id === id);
const saveCareer = () => store.set('gdp_career', career);

function genFixtures(ids) {
  let arr = [...ids].sort(() => rnd() - 0.5);
  const n = arr.length, rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const round = [];
    for (let i = 0; i < n / 2; i++) {
      let h = arr[i], a = arr[n - 1 - i];
      if ((i === 0 && r % 2 === 1) || (i > 0 && (r + i) % 2 === 1)) [h, a] = [a, h];
      round.push({ h, a, res: null });
    }
    rounds.push(round);
    arr.splice(1, 0, arr.pop());
  }
  const second = rounds.map(rd => rd.map(f => ({ h: f.a, a: f.h, res: null })));
  return rounds.concat(second);
}

/* ==========================================================
   CHAMPIONS LEAGUE E EUROPA LEAGUE (novo formato)
   Fase de liga única: cada time joga 8 jogos contra 8 adversários diferentes (4 em casa, 4 fora).
   Melhores direto para a fase seguinte; os do meio fazem playoff em ida e volta; depois mata-mata.
   ========================================================== */
const KO_NAMES = { 16: 'Oitavas', 8: 'Quartas', 4: 'Semifinal', 2: 'Final' };
const COMP_NAMES = { ucl: 'Champions League', uel: 'Europa League' };

function compParticipants(type) {
  const all = db.teams.map(t => ({ t, o: teamOvr(t) }));
  const eu = all.filter(x => x.t.reg !== 'BR').sort((a, b) => b.o - a.o);
  const br = all.filter(x => x.t.reg === 'BR').sort((a, b) => b.o - a.o);
  const size = n => Math.floor(n / 4) * 4;
  const nUcl = Math.min(24, size(eu.length));
  let pickList;
  if (type === 'ucl') pickList = eu.slice(0, nUcl);
  else { const rest = eu.slice(nUcl).concat(br); pickList = rest.slice(0, Math.min(24, size(rest.length))); }
  return { teams: pickList.map(x => x.t), n: pickList.length, ok: pickList.length >= 12 };
}

function compInit(c, type) {
  const N = c.teams.length, field = N >= 24 ? 16 : 8;
  c.comp = { type, name: COMP_NAMES[type], stage: 'league', stageLabel: 'Fase de liga', field, d: field / 2, m: field / 2, ties: null, two: false, champion: null, out: {}, rank: {}, history: [] };
}

function circleRounds(arr) {
  const a = [...arr], n = a.length, rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) pairs.push([a[i], a[n - 1 - i]]);
    rounds.push(pairs);
    a.splice(1, 0, a.pop());
  }
  return rounds;
}

function compLeagueRounds(c) {
  const ids = c.teams.map(t => t.id), N = ids.length, R = 8;
  const order = [...ids].sort((a, b) => teamOvr(CT(c, b)) - teamOvr(CT(c, a)));
  const pot = {};
  order.forEach((id, i) => { pot[id] = Math.min(3, Math.floor(i * 4 / N)); });
  let best = null;
  for (let att = 0; att < 300; att++) {
    const arr = [...ids].sort(() => Math.random() - 0.5);
    const all = circleRounds(arr);
    const idx = all.map((_, i) => i).sort(() => Math.random() - 0.5).slice(0, R);
    const cnt = {};
    ids.forEach(id => { cnt[id] = [0, 0, 0, 0]; });
    idx.forEach(r => all[r].forEach(([a, b]) => { cnt[a][pot[b]]++; cnt[b][pot[a]]++; }));
    let score = 0;
    ids.forEach(id => cnt[id].forEach(v => { score += Math.abs(v - 2); }));
    if (!best || score < best.score) best = { score, rounds: idx.map(r => all[r]) };
    if (score === 0) break;
  }
  const edges = [];
  best.rounds.forEach((rd, r) => rd.forEach(([a, b]) => edges.push({ a, b, r, h: null, w: null })));
  const adj = {};
  ids.forEach(id => { adj[id] = []; });
  edges.forEach((e, i) => { adj[e.a].push(i); adj[e.b].push(i); });
  const used = new Array(edges.length).fill(false);
  ids.forEach(start => {
    for (;;) {
      let cur = start, moved = false;
      for (;;) {
        const ei = adj[cur].find(i => !used[i]);
        if (ei === undefined) break;
        used[ei] = true; moved = true;
        const e = edges[ei], other = e.a === cur ? e.b : e.a;
        e.h = cur; e.w = other; cur = other;
      }
      if (!moved) break;
    }
  });
  return best.rounds.map((_, r) => edges.filter(e => e.r === r).map(e => ({ h: e.h, a: e.w, res: null, lab: `Fase de liga • Jogo ${r + 1} de ${R}` })));
}

function bracketOrder(n) {
  if (n === 2) return [1, 2];
  return bracketOrder(n / 2).flatMap(sd => [sd, n + 1 - sd]);
}
function shootout() {
  let a = 0, b = 0;
  for (let i = 0; i < 5; i++) { if (rnd() < 0.76) a++; if (rnd() < 0.76) b++; }
  while (a === b) { if (rnd() < 0.76) a++; if (rnd() < 0.76) b++; }
  return [a, b];
}

function compBuildTies(c, stage, label, pairs, two) {
  const cp = c.comp;
  cp.stage = stage; cp.stageLabel = label; cp.two = two;
  cp.ties = pairs.map(([a, b]) => ({ a, b, winner: null, pen: null, agg: null }));
  const leg1 = [], leg2 = [];
  cp.ties.forEach((t, i) => {
    leg1.push({ h: t.a, a: t.b, res: null, ko: true, tie: i, leg: 1, lab: two ? `${label} • Ida` : label });
    if (two) leg2.push({ h: t.b, a: t.a, res: null, ko: true, tie: i, leg: 2, lab: `${label} • Volta` });
  });
  c.fixtures.push(leg1);
  if (two) c.fixtures.push(leg2);
}

function compStartKO(c) {
  const cp = c.comp, tb = computeTable(c);
  tb.forEach((r, i) => { cp.rank[r.id] = i + 1; if (i >= cp.d + 2 * cp.m) cp.out[r.id] = 'Fase de liga'; });
  const entr = tb.slice(cp.d, cp.d + 2 * cp.m).map(r => r.id), pairs = [];
  for (let i = 0; i < cp.m; i++) pairs.push([entr[entr.length - 1 - i], entr[i]]);
  compBuildTies(c, 'playoff', 'Playoff', pairs, true);
}

function compResolve(c) {
  const cp = c.comp, legs = c.fixtures.slice(cp.two ? -2 : -1), view = [];
  cp.ties.forEach((t, i) => {
    const l1 = legs[0].find(f => f.tie === i), l2 = cp.two ? legs[1].find(f => f.tie === i) : null;
    const ga = l1.res.h + (l2 ? l2.res.a : 0), gb = l1.res.a + (l2 ? l2.res.h : 0);
    t.agg = [ga, gb];
    if (ga !== gb) t.winner = ga > gb ? t.a : t.b;
    else { t.pen = shootout(); t.winner = t.pen[0] > t.pen[1] ? t.a : t.b; }
    cp.out[t.winner === t.a ? t.b : t.a] = cp.stageLabel;
    view.push({ a: t.a, b: t.b, agg: t.agg, pen: t.pen, winner: t.winner });
  });
  cp.history.push({ label: cp.stageLabel, ties: view });
  const winners = cp.ties.map(t => t.winner);
  if (cp.stage === 'final') { cp.champion = winners[0]; cp.ties = null; compFinish(c); return; }
  let field;
  if (cp.stage === 'playoff') {
    const tb = computeTable(c);
    field = tb.slice(0, cp.d).map(r => r.id).concat(winners);
    field.sort((x, y) => cp.rank[x] - cp.rank[y]);
    const ord = bracketOrder(field.length), pairs = [];
    for (let i = 0; i < ord.length; i += 2) pairs.push([field[ord[i + 1] - 1], field[ord[i] - 1]]);
    compBuildTies(c, 'ko', KO_NAMES[field.length], pairs, true);
  } else {
    const pairs = [];
    for (let i = 0; i < winners.length; i += 2) {
      const x = winners[i], y = winners[i + 1];
      pairs.push(cp.rank[x] < cp.rank[y] ? [y, x] : [x, y]);
    }
    if (winners.length === 2) {
      const x = winners[0], y = winners[1];
      compBuildTies(c, 'final', 'Final', [cp.rank[x] < cp.rank[y] ? [x, y] : [y, x]], false);
    } else compBuildTies(c, 'ko', KO_NAMES[winners.length], pairs, true);
  }
}

function compPos(c, id) {
  const cp = c.comp;
  if (cp.champion === id) return 1;
  const o = cp.out[id];
  if (o === 'Final') return 2;
  if (o === 'Semifinal') return 3;
  if (o === 'Quartas') return 5;
  if (o === 'Oitavas') return 9;
  if (o === 'Playoff') return cp.d + cp.m + 1;
  return cp.rank[id] || c.teams.length;
}

function compFinish(c) {
  const cp = c.comp, pos = compPos(c, c.teamId), outLeague = cp.out[c.teamId] === 'Fase de liga';
  const delta = pos === 1 ? 30 : pos <= 3 ? 12 : pos <= 5 ? 4 : outLeague ? -10 : 0;
  c.history.push({ season: c.season, champion: cp.champion, pos });
  const uc = CT(c, c.teamId).coach;
  if (uc) uc.ovr = clamp(uc.ovr + (pos <= 3 ? 2 : outLeague ? -1 : 1), 40, 99);
  c.board = clamp(c.board + delta, 0, 100);
  c.summary = { pos, champ: cp.champion, delta };
  if (c.board <= 0) c.fired = true; else c.stage = 'summary';
}

function compAfterRound(c) {
  if (c.round < c.fixtures.length) return;
  if (c.comp.stage === 'league') compStartKO(c); else compResolve(c);
}

function tieLine(c, t) {
  const A = CT(c, t.a), B = CT(c, t.b), me = t.a === c.teamId || t.b === c.teamId;
  return `<div class="res ${me ? 'me' : ''}"><span>${badge(A)} ${esc(A.name)}</span><span class="sc">${t.agg ? t.agg[0] + ' x ' + t.agg[1] : 'x'}</span><span class="r">${esc(B.name)} ${badge(B)}</span></div>`
    + (t.pen ? `<div class="muted" style="text-align:center;font-size:12px">Pênaltis: ${t.pen[0]} x ${t.pen[1]}</div>` : '');
}
function compKoHTML(c) {
  const cp = c.comp, stages = (cp.history || []).map(h => ({ label: h.label, ties: h.ties, current: false }));
  if (cp.ties && cp.stage !== 'league') {
    const legs = c.fixtures.slice(cp.two ? -2 : -1);
    stages.push({
      label: cp.stageLabel, current: true,
      ties: cp.ties.map((t, i) => {
        const l1 = legs[0].find(f => f.tie === i), l2 = cp.two ? legs[1].find(f => f.tie === i) : null;
        const played = (l1 && l1.res) || (l2 && l2.res);
        const ga = (l1 && l1.res ? l1.res.h : 0) + (l2 && l2.res ? l2.res.a : 0), gb = (l1 && l1.res ? l1.res.a : 0) + (l2 && l2.res ? l2.res.h : 0);
        return { a: t.a, b: t.b, agg: played ? [ga, gb] : null, pen: null };
      })
    });
  }
  if (!stages.length) return '<p class="muted">A fase eliminatória começa depois da fase de liga.</p>';
  return stages.map(st => `<div class="card"><h3>${esc(st.label)}${st.current ? ' (em andamento)' : ''}</h3><div class="res-list">${st.ties.map(t => tieLine(c, t)).join('')}</div></div>`).join('');
}
const compStatus = (c, pos) => {
  if (!c.comp) return pos + 'º lugar';
  const o = c.comp.out[c.teamId];
  if (o) return 'Eliminado: ' + o;
  return c.comp.stage === 'league' ? `${pos}º na fase de liga` : c.comp.stageLabel;
};

/* ---------- Escalação manual do usuário (Carreira) ---------- */
function derivedFormation(lu) {
  const cnt = pos => lu.filter(p => p.pos === pos).length;
  const d = cnt('DEF'), m = cnt('MID'), a = cnt('ATT'), key = `${d}-${m}-${a}`;
  if (FORMATIONS[key]) return key;
  let best = '4-4-2', score = 99;
  Object.entries(FORMATIONS).forEach(([k, [fd, fm, fa]]) => { const sc = Math.abs(fd - d) + Math.abs(fm - m) + Math.abs(fa - a); if (sc < score) { score = sc; best = k; } });
  return best;
}
function lineupCheck(c) {
  if (!c.starters) return { ok: true, auto: true, msgs: [] };
  const me = CT(c, c.teamId), pl = c.starters.map(id => me.players.find(p => p.id === id)).filter(Boolean);
  const cnt = pos => pl.filter(p => p.pos === pos).length, msgs = [];
  if (pl.length !== 11) msgs.push(`Escolha 11 titulares (agora ${pl.length}).`);
  if (cnt('GK') !== 1) msgs.push('É preciso exatamente 1 goleiro.');
  if (cnt('DEF') < 3 || cnt('DEF') > 5) msgs.push('Use de 3 a 5 defensores.');
  if (cnt('MID') < 2 || cnt('MID') > 5) msgs.push('Use de 2 a 5 meio-campistas.');
  if (cnt('ATT') < 1 || cnt('ATT') > 4) msgs.push('Use de 1 a 4 atacantes.');
  return { ok: !msgs.length, auto: false, msgs };
}
function userLineup(c) {
  const me = CT(c, c.teamId), chk = lineupCheck(c);
  if (c.starters && chk.ok) {
    const lu = autoLineup(me, c.formation, c.unavail, c.starters);
    return autoLineup(me, derivedFormation(lu), c.unavail, c.starters);
  }
  return autoLineup(me, c.formation, c.unavail);
}

function newCareer(teamId, coach, ids, srcId, compType) {
  const teams = clone(db.teams.filter(t => !ids || ids.includes(t.id)));
  teams.forEach(ensureCoach);
  const mine = teams.find(t => t.id === teamId);
  if (srcId && srcId !== teamId) {
    const src = teams.find(t => t.id === srcId);
    if (src) src.coach = clone(mine.coach);
  }
  mine.coach = clone(coach);
  ensureCoach(mine);
  const c = {
    manager: mine.coach.name, teamId, season: 1, round: 0, teams, fixtures: compType ? [] : genFixtures(teams.map(t => t.id)),
    scorers: {}, unavail: {}, pendingUn: [], formation: mine.coach.form, tactic: mine.coach.style, board: 60,
    history: [], stage: null, fired: false, offers: null, progress: null, summary: null
  };
  if (compType) { compInit(c, compType); c.fixtures = compLeagueRounds(c); }
  return c;
}

function computeTable(c) {
  const t = {};
  c.teams.forEach(tm => { t[tm.id] = { id: tm.id, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }; });
  c.fixtures.forEach(rd => rd.forEach(f => {
    if (!f.res || f.ko) return;
    const H = t[f.h], A = t[f.a];
    H.p++; A.p++; H.gf += f.res.h; H.ga += f.res.a; A.gf += f.res.a; A.ga += f.res.h;
    if (f.res.h > f.res.a) { H.w++; H.pts += 3; A.l++; }
    else if (f.res.h < f.res.a) { A.w++; A.pts += 3; H.l++; }
    else { H.d++; A.d++; H.pts++; A.pts++; }
  }));
  return Object.values(t).sort((a, b) => b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || a.id.localeCompare(b.id));
}

function tableHTML(c) {
  const rows = computeTable(c);
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr>
    <th>#</th><th class="l">Time</th><th>Pts</th><th>J</th><th>V</th><th>E</th><th>D</th><th class="hide-s">GP</th><th class="hide-s">GC</th><th>SG</th></tr></thead><tbody>
    ${rows.map((r, i) => {
      const t = CT(c, r.id);
      const zone = c.comp ? (i < c.comp.d ? ' z1' : i < c.comp.d + 2 * c.comp.m ? ' z2' : '') : '';
      return `<tr class="${r.id === c.teamId ? 'me' : ''}${zone}"><td>${i + 1}</td><td class="l">${badge(t)}<span class="tn">${esc(t.name)}</span></td>
        <td><b>${r.pts}</b></td><td>${r.p}</td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td class="hide-s">${r.gf}</td><td class="hide-s">${r.ga}</td><td>${r.gf - r.ga}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

const userFx = c => (c.fixtures[c.round] || []).find(f => f.h === c.teamId || f.a === c.teamId);

function userForm(c) {
  const out = [];
  c.fixtures.forEach(rd => rd.forEach(f => {
    if (!f.res || (f.h !== c.teamId && f.a !== c.teamId)) return;
    const mine = f.h === c.teamId ? f.res.h : f.res.a, th = f.h === c.teamId ? f.res.a : f.res.h;
    out.push(mine > th ? 'V' : mine < th ? 'D' : 'E');
  }));
  return out.slice(-5);
}
const formHTML = arr => arr.length ? `<span class="form">${arr.map(x => `<i class="${x}">${x}</i>`).join('')}</span>` : '<span class="muted">Sem jogos</span>';

function resultLine(c, f) {
  const H = CT(c, f.h), A = CT(c, f.a), me = f.h === c.teamId || f.a === c.teamId;
  return `<div class="res ${me ? 'me' : ''}"><span>${badge(H)} ${esc(H.name)}</span><span class="sc">${f.res ? f.res.h + ' x ' + f.res.a : 'x'}</span><span class="r">${esc(A.name)} ${badge(A)}</span></div>`;
}

function renderCareer() {
  const c = career;
  if (!c) { renderMenu(); show('menu'); return; }
  const me = CT(c, c.teamId);
  const tb = computeTable(c), pos = tb.findIndex(r => r.id === c.teamId) + 1;
  const tabs = [['home', 'Painel'], ['table', 'Classificação'], ['squad', 'Elenco'], ['tactics', 'Tática'], ['fixtures', 'Calendário'], ['scorers', 'Artilharia']];
  if (c.comp) tabs.splice(2, 0, ['ko', 'Mata-mata']);
  $('#screen-career').innerHTML = `
    <div class="career-head">
      <div class="who">${badge(me, true)}${coachFace(me, 'md')}<div><h2>${esc(me.name)}</h2><span class="muted">Técnico ${esc(c.manager)} (nível ${me.coach ? me.coach.ovr : '-'}) • ${c.comp ? esc(c.comp.name) + ' • ' : ''}Temporada ${c.season} • ${compStatus(c, pos)}</span></div></div>
      <div style="min-width:170px"><span class="muted">Confiança da diretoria: ${c.board}%</span><div class="meter"><i style="width:${c.board}%"></i></div></div>
    </div>
    <div class="tabs" role="tablist">${tabs.map(([k, n]) => `<button class="tab ${careerTab === k ? 'on' : ''}" data-act="ct-tab" data-v="${k}">${n}</button>`).join('')}</div>
    <div id="career-body">${careerBody(c)}</div>`;
  show('career');
}

function careerBody(c) {
  const me = CT(c, c.teamId);
  switch (careerTab) {
    case 'table': return tableHTML(c) + (c.comp ? `<p class="muted" style="margin-top:8px">Faixa verde: classificados direto para as ${KO_NAMES[c.comp.field].toLowerCase()}. Faixa azul: playoff em ida e volta. Sem faixa: eliminados.</p>` : '');
    case 'ko': return compKoHTML(c);
    case 'squad': {
      const lu = userLineup(c), chk = lineupCheck(c);
      const sel = c.starters ? new Set(c.starters) : new Set(lu.map(p => p.id));
      const nSel = [...sel].filter(id => me.players.some(p => p.id === id) && !c.unavail[id]).length;
      const groups = [['GK', 'Goleiros'], ['DEF', 'Defensores'], ['MID', 'Meio-campistas'], ['ATT', 'Atacantes']];
      const sec = ([pos, label]) => {
        const rows = me.players.filter(p => p.pos === pos).sort((a, b) => b.ovr - a.ovr);
        if (!rows.length) return '';
        return `<div class="sq-group"><h4>${label} <span class="muted">(${rows.filter(p => sel.has(p.id)).length} titular${rows.filter(p => sel.has(p.id)).length === 1 ? '' : 'es'})</span></h4>
          <div class="sq-head"><span></span><span>Jogador</span><span>Ovr</span><span>Gols</span><span>Situação</span></div>
          ${rows.map(p => {
            const u = c.unavail[p.id], on = sel.has(p.id);
            const btn = u ? `<span class="tgl bad">${u.type === 'inj' ? 'Lesionado' : 'Suspenso'} ${u.left}</span>` : `<button class="tgl ${on ? 'on' : ''}" data-act="sq-toggle" data-id="${p.id}">${on ? 'Titular' : 'Reserva'}</button>`;
            return `<div class="sq-row"><span class="sq-av">${avatarHTML(p.name, me, p.id)}</span><span class="sq-name">${esc(p.name)}</span><b class="sq-ovr">${p.ovr}</b><span class="sq-g">${(c.scorers[p.id] || {}).goals || 0}</span>${btn}</div>`;
          }).join('')}</div>`;
      };
      return `<div class="card"><h3>Titulares ${nSel}/11 • ${derivedFormation(lu)}</h3>
        <p class="muted">${c.starters ? 'Escalação manual. Toque em Titular para tirar e em Reserva para colocar.' : 'Escalação automática com os melhores de cada posição. Toque em um jogador para montar a sua.'}</p>
        ${c.starters && !chk.ok ? `<p class="banner" style="margin-top:8px">${esc(chk.msgs.join(' '))}</p>` : ''}
        ${c.starters && chk.ok && [...c.starters].some(id => c.unavail[id]) ? '<p class="muted" style="margin-top:6px">Titular lesionado ou suspenso é trocado automaticamente na partida.</p>' : ''}
        ${c.starters ? '<div class="btn-row" style="margin-top:8px"><button class="btn ghost small" data-act="sq-auto">Voltar para a escalação automática</button></div>' : ''}
      </div>${groups.map(sec).join('')}`;
    }
    case 'tactics': {
      const lu = userLineup(c);
      return `<div class="card"><h3>Formação</h3>
        <div class="opt-group">${AI_FORMS.map(f => `<button class="opt ${c.formation === f ? 'on' : ''}" data-act="set-form" data-v="${f}">${f}</button>`).join('')}</div>
        <h3>Postura</h3>
        <div class="opt-group">${Object.entries(TACTICS).map(([k, v]) => `<button class="opt ${c.tactic === k ? 'on' : ''}" data-act="set-tac" data-v="${k}">${v}</button>`).join('')}</div>
        ${barsHTML(me, c.formation, c.tactic).replace('class="bars"', 'class="bars"')}
      </div>
      <div class="card"><h3>Time titular</h3><div class="xi">${lu.map(p => `<div><b>${POS_LABEL[p.pos]}</b><span>${esc(p.name)}</span><span>${p.ovr}</span></div>`).join('')}</div>
      <p class="muted" style="margin-top:8px">${c.starters ? 'Você está usando uma escalação manual (aba Elenco). Escolher uma formação aqui volta para a automática.' : 'A escalação é montada automaticamente. Para escolher os titulares, use a aba Elenco.'}</p></div>`;
    }
    case 'fixtures': {
      return `<div class="res-list">${c.fixtures.map((rd, i) => {
        const f = rd.find(x => x.h === c.teamId || x.a === c.teamId);
        if (!f) return '';
        return `<div><span class="muted">${esc(f.lab || 'Rodada ' + (i + 1))}${i === c.round ? ' • próxima' : ''}</span>${resultLine(c, f)}</div>`;
      }).join('')}</div>`;
    }
    case 'scorers': {
      const all = Object.entries(c.scorers).map(([id, v]) => ({ ...v, id })).sort((a, b) => b.goals - a.goals || a.name.localeCompare(b.name));
      const mine = scorerFilter === 'mine';
      const list = (mine ? all.filter(s => s.team === c.teamId) : all).slice(0, mine ? 10 : 15);
      const chips = `<div class="opt-group" style="margin:0 0 12px">${[['all', 'Todos'], ['mine', 'Meu clube']].map(([k, n]) => `<button class="opt ${scorerFilter === k ? 'on' : ''}" data-act="sc-filter" data-v="${k}">${n}</button>`).join('')}</div>`;
      if (!list.length) return chips + `<p class="muted">${mine ? 'Ainda não há gols do seu clube.' : 'Ainda não há gols nesta temporada.'}</p>`;
      const gl = n => `${n} ${n === 1 ? 'gol' : 'gols'}`;
      const top = list[0], tt = CT(c, top.team);
      let rk = 0;
      const rows = list.map((s, i) => {
        if (i === 0 || s.goals !== list[i - 1].goals) rk = i + 1;
        const t = CT(c, s.team);
        return `<div class="sc-row ${s.team === c.teamId ? 'me' : ''}"><span class="sc-rank r${rk}">${rk}</span><span class="sq-av">${avatarHTML(s.name, t, s.id)}</span>
          <span class="sc-info"><span class="sq-name">${esc(s.name)}</span><span class="sc-team">${badge(t)} <span class="tn">${esc(t.name)}</span></span></span><b class="sc-goals">${s.goals}</b></div>`;
      }).join('');
      return `${chips}
        <div class="card sc-lead"><span class="sq-av lead">${avatarHTML(top.name, tt, top.id, 'lg')}</span>
          <div><span class="muted">Artilheiro</span><br><strong class="sc-leadname">${esc(top.name)}</strong><br>${badge(tt)} <span class="muted"><span class="tn">${esc(tt.name)}</span> • ${gl(top.goals)}</span></div></div>
        <div class="sc-list"><div class="sc-head"><span>#</span><span></span><span>Jogador</span><span>Gols</span></div>${rows}</div>`;
    }
    default: {
      const fx = userFx(c);
      const last = c.round > 0 ? c.fixtures[c.round - 1] : null;
      const lastCard = last ? `<div class="card"><h3>Resultados da rodada anterior</h3><div class="res-list">${last.map(f => resultLine(c, f)).join('')}</div></div>` : '';
      if (!fx) {
        const out = c.comp && c.comp.out[c.teamId];
        return `<div class="card"><h3>${esc(c.comp ? c.comp.stageLabel : 'Rodada')}</h3>
          <p>${out ? `Seu clube foi eliminado (${esc(out)}).` : 'Seu clube não joga nesta rodada. Os outros jogos acontecem agora.'}</p>
          <div class="btn-row"><button class="btn primary" data-act="c-sim">Simular rodada</button>${out ? '<button class="btn" data-act="c-sim-end">Simular até o fim</button>' : ''}</div></div>${lastCard}`;
      }
      const H = CT(c, fx.h), A = CT(c, fx.a);
      const opp = fx.h === c.teamId ? A : H;
      const leg1 = fx.leg === 2 ? c.fixtures[c.round - 1].find(f => f.tie === fx.tie) : null;
      return `<div class="card"><h3>${esc(fx.lab || `Rodada ${c.round + 1} de ${c.fixtures.length}`)}</h3>
        <div class="next-match"><div>${badge(H, true)}<strong>${esc(H.name)}</strong><span class="coach-line">${coachFace(H)}<span>${esc(H.coach.name)}</span></span></div><span class="vs">x</span><div>${badge(A, true)}<strong>${esc(A.name)}</strong><span class="coach-line">${coachFace(A)}<span>${esc(A.coach.name)}</span></span></div></div>
        <p class="muted" style="text-align:center">${fx.h === c.teamId ? 'Jogo em casa' : 'Jogo fora de casa'} • Overall ${teamOvr(me, c.formation)} contra ${teamOvr(opp)}</p>
        ${leg1 && leg1.res ? `<p class="muted" style="text-align:center">Jogo de ida: ${esc(CT(c, leg1.h).short)} ${leg1.res.h} x ${leg1.res.a} ${esc(CT(c, leg1.a).short)}</p>` : ''}
        <p style="margin-top:10px">Sua forma: ${formHTML(userForm(c))}</p>
        <div class="btn-row"><button class="btn primary" data-act="c-play">Jogar ao vivo</button><button class="btn" data-act="c-sim">Simular rodada</button></div>
      </div>
      ${lastCard}`;
    }
  }
}

function playCareerRound(live) {
  const c = career, fx = userFx(c);
  if (!fx) { if (c.comp) completeRound(null, null, null); return; }
  const chk = lineupCheck(c);
  if (c.starters && !chk.ok) { toast(chk.msgs[0] + ' Ajuste na aba Elenco.'); return; }
  const userSide = fx.h === c.teamId ? 'h' : 'a';
  const o = { hUn: c.unavail, aUn: c.unavail };
  const uForm = c.starters ? derivedFormation(userLineup(c)) : c.formation, uStart = c.starters || null;
  if (userSide === 'h') { o.hForm = uForm; o.hStart = uStart; o.hTac = c.tactic; o.aForm = aiForm(CT(c, fx.a)); o.aTac = aiTac(CT(c, fx.a)); }
  else { o.aForm = uForm; o.aStart = uStart; o.aTac = c.tactic; o.hForm = aiForm(CT(c, fx.h)); o.hTac = aiTac(CT(c, fx.h)); }
  const m = createMatch(CT(c, fx.h), CT(c, fx.a), o);
  if (live) {
    startMatchUI(m, { control: [userSide], title: `${fx.lab || 'Rodada ' + (c.round + 1)} • ${c.comp ? c.comp.name + ' • ' : ''}Temporada ${c.season}`, onFinish: () => completeRound(fx, m, userSide) });
  } else {
    simulateAll(m);
    completeRound(fx, m, userSide);
  }
}

function recordResult(c, fx, m) {
  fx.res = { h: m.score.h, a: m.score.a };
  m.goals.forEach(g => {
    const s = c.scorers[g.id] || (c.scorers[g.id] = { name: g.name, team: g.side === 'h' ? fx.h : fx.a, goals: 0 });
    s.goals++;
  });
  ['h', 'a'].forEach(side => {
    m.sides[side].lineup.forEach(p => {
      if (!p.ref) return;
      if (rnd() < 0.012) c.pendingUn.push({ id: p.id, type: 'inj', left: ri(1, 4) });
    });
  });
  m.reds.forEach(r => c.pendingUn.push({ id: r.id, type: 'sus', left: 1 }));
}

function completeRound(fx, m, userSide) {
  const c = career;
  if (fx) recordResult(c, fx, m);
  c.fixtures[c.round].forEach(f => {
    if (f === fx || f.res) return;
    const mm = createMatch(CT(c, f.h), CT(c, f.a), { hUn: c.unavail, aUn: c.unavail, hForm: aiForm(CT(c, f.h)), aForm: aiForm(CT(c, f.a)), hTac: aiTac(CT(c, f.h)), aTac: aiTac(CT(c, f.a)) });
    simulateAll(mm);
    recordResult(c, f, mm);
  });
  for (const id in c.unavail) { if (--c.unavail[id].left <= 0) delete c.unavail[id]; }
  c.pendingUn.forEach(u => { c.unavail[u.id] = { type: u.type, left: u.left }; });
  c.pendingUn = [];
  if (fx) {
    const mine = userSide === 'h' ? m.score.h : m.score.a, th = userSide === 'h' ? m.score.a : m.score.h;
    c.board = clamp(c.board + (mine > th ? 4 : mine < th ? -3 : 0), 0, 100);
  }
  c.round++;
  if (c.board <= 0) c.fired = true;
  else if (c.comp) compAfterRound(c);
  else if (c.round >= c.fixtures.length) finishSeason(c);
  saveCareer();
  const txt = fx ? `Resultado: ${CT(c, fx.h).short} ${m.score.h} x ${m.score.a} ${CT(c, fx.a).short}` : 'Rodada simulada.';
  if (c.fired) renderFired();
  else if (c.stage) renderSeasonEnd();
  else { careerTab = 'home'; renderCareer(); toast(txt); }
}

function finishSeason(c) {
  const tb = computeTable(c), n = tb.length;
  const pos = tb.findIndex(r => r.id === c.teamId) + 1;
  const delta = pos === 1 ? 30 : pos <= 3 ? 12 : pos > n - 3 ? -15 : 0;
  c.history.push({ season: c.season, champion: tb[0].id, pos });
  const uc = CT(c, c.teamId).coach;
  if (uc) uc.ovr = clamp(uc.ovr + (pos <= 3 ? 2 : pos > n - 3 ? -1 : 1), 40, 99);
  c.board = clamp(c.board + delta, 0, 100);
  c.summary = { pos, champ: tb[0].id, delta };
  if (c.board <= 0) c.fired = true; else c.stage = 'summary';
}

function progressTeams(c) {
  const changes = [];
  c.teams.forEach(t => t.players.forEach(p => {
    const d = p.ovr >= 80 ? ri(-3, 1) : p.ovr >= 70 ? ri(-2, 2) : ri(-1, 3);
    const n = clamp(p.ovr + d, 40, 95);
    if (t.id === c.teamId && n !== p.ovr) changes.push({ name: p.name, pos: p.pos, from: p.ovr, to: n });
    p.ovr = n;
  }));
  return changes.sort((a, b) => Math.abs(b.to - b.from) - Math.abs(a.to - a.from)).slice(0, 8);
}

function genOffers(c) {
  const base = teamOvr(CT(c, c.teamId));
  return [0, 1, 2].map(() => ({ id: uid(), name: randName(), pos: pick(POS), ovr: clamp(base + ri(-2, 7), 55, 92) }));
}

function startNextSeason() {
  const c = career;
  c.season++; c.round = 0;
  if (c.comp) { compInit(c, c.comp.type); c.fixtures = compLeagueRounds(c); } else c.fixtures = genFixtures(c.teams.map(t => t.id));
  c.scorers = {}; c.unavail = {}; c.pendingUn = []; c.stage = null; c.offers = null; c.progress = null; c.summary = null;
  saveCareer();
  careerTab = 'home';
  renderCareer();
  toast(`Temporada ${c.season} começou!`);
}

/* ==========================================================
   JANELA DE TRANSFERÊNCIAS (fim de temporada na Carreira)
   Compras, vendas, empréstimos, propostas, rumores e negócios entre outros clubes.
   Valores em milhões de euros, estimados a partir do overall e da posição.
   ========================================================== */
const TW_DAYS = 30, SQUAD_MAX = 32, SQUAD_MIN = 18;
const POS_MULT = { GK: 0.8, DEF: 0.9, MID: 1, ATT: 1.15 };
const MIN_POS = { GK: 2, DEF: 5, MID: 5, ATT: 3 }, START_POS = { GK: 1, DEF: 4, MID: 4, ATT: 3 };
const r1 = v => Math.round(v * 10) / 10;
const playerValue = p => Math.max(0.2, r1(0.4 * Math.exp(0.17 * (p.ovr - 55)) * (POS_MULT[p.pos] || 1)));
function fmtM(v) {
  const n = r1(v), s = (n >= 100 ? String(Math.round(n)) : n.toFixed(1)).replace('.', LANG === 'en' ? '.' : ',');
  return { pt: `€${s} mi`, en: `€${s}M`, es: `€${s} M`, fr: `${s} M€`, id: `€${s} jt` }[LANG] || `€${s}M`;
}
const teamBase = t => t.players.map(playerValue).sort((a, b) => b - a).slice(0, 14).reduce((s, v) => s + v, 0) * 0.28;
const ensureBudget = c => { if (c.budget == null) c.budget = r1(teamBase(CT(c, c.teamId))); };
const mTok = v => `⟦${r1(v)}⟧`;
const twFmt = t => String(t).replace(/⟦([\d.]+)⟧/g, (_, v) => fmtM(parseFloat(v)));
const twLog = (c, txt) => { c.tw.news.unshift({ day: c.tw.day, txt }); c.tw.news = c.tw.news.slice(0, 80); };

function twFind(c, id) {
  for (const t of c.teams) { const p = t.players.find(x => x.id === id); if (p) return { p, t }; }
  return null;
}
function twFill(c, t) {
  const avg = t.players.length ? t.players.reduce((s, p) => s + p.ovr, 0) / t.players.length : 62;
  Object.keys(MIN_POS).forEach(pos => {
    while (t.players.filter(p => p.pos === pos).length < MIN_POS[pos]) {
      t.players.push({ id: uid(), name: randName(), pos, ovr: clamp(Math.round(avg - 14 + ri(-3, 3)), 45, 68) });
    }
  });
}
function twMove(c, p, from, to) {
  from.players = from.players.filter(x => x !== p);
  to.players.push(p);
  if ((from.id === c.teamId || to.id === c.teamId) && c.starters && c.starters.includes(p.id)) c.starters = null;
  if (from.id !== c.teamId) twFill(c, from);
}
function twKeepsSquad(me, p) {
  const left = me.players.filter(x => x !== p);
  return left.length >= SQUAD_MIN && Object.keys(MIN_POS).every(pos => left.filter(x => x.pos === pos).length >= MIN_POS[pos]);
}
function twAsk(c, p, t) {
  const v = playerValue(p), rank = t.players.filter(x => x.pos === p.pos).sort((a, b) => b.ovr - a.ovr).findIndex(x => x.id === p.id);
  const star = rank < START_POS[p.pos];
  return { v, star, ask: r1(v * (star ? 1.25 : 1)) };
}
function twReturnLoans(c) {
  c.teams.forEach(t => [...t.players].forEach(p => {
    if (!p.loan || p.loan.until > c.season) return;
    const owner = CT(c, p.loan.from);
    delete p.loan;
    if (owner && owner !== t) { twMove(c, p, t, owner); if (owner.id === c.teamId || t.id === c.teamId) twLog(c, `${p.name} volta de empréstimo para ${owner.name}.`); }
  }));
}

function twInit(c) {
  ensureBudget(c);
  const me = CT(c, c.teamId), n = c.teams.length, pos = c.summary ? c.summary.pos : Math.ceil(n / 2);
  const income = r1(teamBase(me) * 0.18 * (pos === 1 ? 1.8 : pos <= 3 ? 1.4 : pos <= n / 2 ? 1.1 : 0.9));
  c.budget = r1(c.budget + income);
  c.tw = { day: 1, tab: 'sum', news: [], offers: [], rumors: [], listed: {}, watch: [], ai: {}, q: '', pos: 'ALL', sort: 'ovr', sel: null, my: null, loanPick: null, shown: 30, msg: '', search: false, income };
  c.teams.forEach(t => { c.tw.ai[t.id] = r1(teamBase(t) * (0.6 + rnd() * 0.8)); });
  twReturnLoans(c);
  twLog(c, 'Janela de transferências aberta.');
  twLog(c, `Receitas da temporada: ${mTok(income)}.`);
}

function twBuy(c, id, fee) {
  const f = twFind(c, id), me = CT(c, c.teamId);
  if (!f || f.t === me) return 'Jogador indisponível.';
  if (f.p.loan) return 'Jogador emprestado: não pode ser vendido agora.';
  if (me.players.length >= SQUAD_MAX) return 'Seu elenco está cheio (máx. 32).';
  if (!(fee > 0)) return 'Digite um valor para a proposta.';
  if (fee > c.budget) return 'Orçamento insuficiente.';
  const { ask } = twAsk(c, f.p, f.t);
  if (fee >= ask) {
    const gap = f.p.ovr - teamOvr(me);
    if (gap > 4 && rnd() < Math.min(0.5, gap * 0.05)) return `O jogador ${f.p.name} recusou os termos pessoais.`;
    twMove(c, f.p, f.t, me);
    c.budget = r1(c.budget - fee); c.tw.ai[f.t.id] = r1((c.tw.ai[f.t.id] || 0) + fee);
    c.tw.watch = c.tw.watch.filter(x => x !== id); c.tw.sel = null;
    twLog(c, `Você contratou ${f.p.name} (${f.t.name}) por ${mTok(fee)}.`);
    return `Proposta aceita! ${f.p.name} é seu novo jogador.`;
  }
  c.tw.fee = ask;
  if (fee >= ask * 0.85) return `Contraproposta: o clube pede ${fmtM(ask)} por ${f.p.name}.`;
  return 'Proposta recusada. Está muito abaixo do valor.';
}
function twLoanIn(c, id) {
  const f = twFind(c, id), me = CT(c, c.teamId);
  if (!f || f.t === me) return 'Jogador indisponível.';
  if (f.p.loan) return 'Jogador emprestado: não pode ser vendido agora.';
  if (me.players.length >= SQUAD_MAX) return 'Seu elenco está cheio (máx. 32).';
  const { v, star } = twAsk(c, f.p, f.t), fee = r1(Math.max(0.1, v * 0.07 * (star ? 1.5 : 1)));
  if (fee > c.budget) return 'Orçamento insuficiente.';
  if (star && rnd() < 0.7) return 'O clube não empresta titulares importantes.';
  f.p.loan = { from: f.t.id, until: c.season + 1 };
  twMove(c, f.p, f.t, me);
  c.budget = r1(c.budget - fee); c.tw.ai[f.t.id] = r1((c.tw.ai[f.t.id] || 0) + fee); c.tw.sel = null;
  twLog(c, `Você contratou ${f.p.name} por empréstimo.`);
  return `Empréstimo aceito! ${f.p.name} joga com você até o fim da próxima temporada (taxa ${fmtM(fee)}).`;
}
function twMakeOffer(c, p, base, club) {
  const tw = c.tw, cands = c.teams.filter(t => t.id !== c.teamId && t.players.length < SQUAD_MAX && (tw.ai[t.id] || 0) >= playerValue(p) * 0.7);
  const buyer = club || (cands.length ? pick(cands) : null);
  if (!buyer) return;
  const loan = !tw.listed[p.id] && rnd() < 0.15;
  const fee = loan ? r1(Math.max(0.1, playerValue(p) * 0.05)) : r1(Math.max(0.2, base * (0.85 + rnd() * 0.35)));
  tw.offers.push({ id: uid(), pid: p.id, from: buyer.id, fee, loan, day: tw.day });
  twLog(c, loan ? `Proposta de empréstimo de ${buyer.name} por ${p.name}.` : `Proposta de ${buyer.name} por ${p.name}: ${mTok(fee)}.`);
}
function twAiDeal(c) {
  const tw = c.tw, ais = c.teams.filter(t => t.id !== c.teamId);
  for (let k = 0; k < 12; k++) {
    const buyer = pick(ais), seller = pick(ais);
    if (buyer === seller || buyer.players.length >= SQUAD_MAX || seller.players.length <= SQUAD_MIN) continue;
    const p = pick(seller.players);
    if (!p || p.loan) continue;
    const worst = buyer.players.filter(x => x.pos === p.pos).sort((a, b) => b.ovr - a.ovr)[START_POS[p.pos] - 1];
    if (worst && p.ovr < worst.ovr + 2) continue;
    const fee = r1(playerValue(p) * (1 + rnd() * 0.3));
    if (fee > (tw.ai[buyer.id] || 0) * 0.8) continue;
    const loan = rnd() < 0.15;
    if (loan) { p.loan = { from: seller.id, until: c.season + 1 }; twMove(c, p, seller, buyer); twLog(c, `Oficial: ${p.name} vai de ${seller.name} para ${buyer.name} por empréstimo.`); }
    else { twMove(c, p, seller, buyer); tw.ai[buyer.id] = r1(tw.ai[buyer.id] - fee); tw.ai[seller.id] = r1((tw.ai[seller.id] || 0) + fee); twLog(c, `Oficial: ${p.name} vai de ${seller.name} para ${buyer.name} por ${mTok(fee)}.`); }
    return;
  }
}
function twDay(c) {
  const tw = c.tw, me = CT(c, c.teamId);
  if (tw.day >= TW_DAYS) return;
  tw.day++;
  tw.offers = tw.offers.filter(o => tw.day - o.day <= 3 && twFind(c, o.pid) && twFind(c, o.pid).t === me);
  Object.keys(tw.listed).forEach(pid => {
    const f = twFind(c, pid);
    if (!f || f.t !== me) { delete tw.listed[pid]; return; }
    if (!tw.offers.some(o => o.pid === pid) && rnd() < 0.4) twMakeOffer(c, f.p, tw.listed[pid]);
  });
  [...me.players].sort((a, b) => b.ovr - a.ovr).slice(0, 6).forEach(p => {
    if (tw.listed[p.id] || p.loan || tw.offers.some(o => o.pid === p.id) || rnd() > 0.07) return;
    const club = pick(c.teams.filter(t => t.id !== c.teamId));
    tw.rumors.unshift({ pid: p.id, club: club.id, day: tw.day });
    tw.rumors = tw.rumors.slice(0, 12);
    twLog(c, `Rumor: ${club.name} tem interesse em ${p.name}.`);
    if (rnd() < 0.5) twMakeOffer(c, p, playerValue(p) * 1.15, club);
  });
  for (let i = ri(1, 3); i > 0; i--) twAiDeal(c);
  if (tw.day >= TW_DAYS) twLog(c, 'Janela encerrada.');
}
function twAccept(c, oid) {
  const tw = c.tw, o = tw.offers.find(x => x.id === oid), me = CT(c, c.teamId);
  if (!o) return 'Proposta expirada.';
  const f = twFind(c, o.pid), buyer = CT(c, o.from);
  if (!f || f.t !== me) return 'Proposta expirada.';
  if (!twKeepsSquad(me, f.p)) return 'Vender deixaria seu elenco incompleto (mínimo de 18 jogadores e 2 goleiros).';
  if (buyer.players.length >= SQUAD_MAX) return 'O clube não tem vaga no elenco.';
  if (o.loan) { f.p.loan = { from: me.id, until: c.season + 1 }; twMove(c, f.p, me, buyer); c.budget = r1(c.budget + o.fee); twLog(c, `Você emprestou ${f.p.name} para ${buyer.name}.`); }
  else { twMove(c, f.p, me, buyer); c.budget = r1(c.budget + o.fee); tw.ai[buyer.id] = r1((tw.ai[buyer.id] || 0) - o.fee); twLog(c, `Você vendeu ${f.p.name} para ${buyer.name} por ${mTok(o.fee)}.`); }
  tw.offers = tw.offers.filter(x => x.pid !== o.pid); delete tw.listed[o.pid]; tw.my = null;
  return `Negócio fechado: ${f.p.name}.`;
}

function twRows(c) {
  const tw = c.tw, q = normName(tw.q || '');
  let list = [];
  c.teams.forEach(t => { if (t.id !== c.teamId) t.players.forEach(p => list.push({ p, t })); });
  if (tw.pos === 'WATCH') list = list.filter(x => tw.watch.includes(x.p.id));
  else if (tw.pos !== 'ALL') list = list.filter(x => x.p.pos === tw.pos);
  if (q) list = list.filter(x => normName(x.p.name).includes(q) || normName(x.t.name).includes(q));
  const key = { ovr: x => -x.p.ovr, high: x => -playerValue(x.p), low: x => playerValue(x.p) }[tw.sort] || (x => -x.p.ovr);
  list.sort((a, b) => key(a) - key(b) || a.p.name.localeCompare(b.p.name));
  return list;
}
function twRowHTML(c, x) {
  const p = x.p, t = x.t;
  return `<button class="mk-row" data-act="tw-open" data-id="${p.id}"><span class="sq-av">${avatarHTML(p.name, t, p.id)}</span>
    <span class="mk-info"><span class="sq-name">${esc(p.name)}</span><span class="mk-sub">${badge(t)} <span class="tn">${esc(t.name)}</span> • ${POS_LABEL[p.pos]}${p.loan ? ' • 🔁' : ''}</span></span>
    <b class="mk-ovr">${p.ovr}</b><span class="mk-val">${fmtM(playerValue(p))}</span></button>`;
}
function twListHTML(c) {
  const rows = twRows(c), tw = c.tw;
  if (!rows.length) return '<p class="muted">Nenhum jogador encontrado.</p>';
  return rows.slice(0, tw.shown).map(x => twRowHTML(c, x)).join('') + (rows.length > tw.shown ? `<div class="btn-row"><button class="btn ghost" data-act="tw-more">Mostrar mais</button></div>` : '');
}
function twRefreshList() { const el = $('#mk-list'); if (el && career && career.tw) el.innerHTML = twListHTML(career); }

function renderTransfer() {
  const c = career;
  if (!c.tw) { ensureBudget(c); twInit(c); saveCareer(); }
  const tw = c.tw, me = CT(c, c.teamId), closed = tw.day >= TW_DAYS;
  const tabs = [['sum', 'Resumo'], ['mkt', 'Mercado'], ['sq', 'Meu elenco'], ['off', 'Propostas'], ['news', 'Notícias']];
  const nOff = tw.offers.length;
  let body = '';
  if (tw.tab === 'mkt') {
    const sel = tw.sel && twFind(c, tw.sel);
    const chips = [['ALL', 'Todos'], ['GK', POS_LABEL.GK], ['DEF', POS_LABEL.DEF], ['MID', POS_LABEL.MID], ['ATT', POS_LABEL.ATT], ['WATCH', '⭐']];
    let detail = '';
    if (sel) {
      const p = sel.p, t = sel.t, { ask } = twAsk(c, p, t);
      detail = `<div class="card tw-detail"><div class="tw-head"><span class="sq-av">${avatarHTML(p.name, t, p.id, 'lg')}</span>
        <div><strong class="sc-leadname">${esc(p.name)}</strong><br>${badge(t)} <span class="muted"><span class="tn">${esc(t.name)}</span> • ${POS_LABEL[p.pos]} • Overall ${p.ovr}</span><br><span class="muted">Valor de mercado: <b style="color:var(--chalk)">${fmtM(playerValue(p))}</b></span>${p.loan ? '<br><span class="tag">Emprestado</span>' : ''}</div></div>
        ${closed ? '<p class="muted">A janela está encerrada.</p>' : `<label class="f" style="margin-top:10px">Sua proposta (milhões de €)<input type="number" inputmode="decimal" id="tw-fee" step="0.5" min="0" value="${tw.fee != null ? tw.fee : ask}"></label>
        <div class="btn-row"><button class="btn primary" data-act="tw-bid" data-id="${p.id}">Fazer proposta</button><button class="btn" data-act="tw-loanin" data-id="${p.id}">Pedir por empréstimo</button>
        <button class="btn ghost" data-act="tw-watch" data-id="${p.id}">${tw.watch.includes(p.id) ? '⭐ Remover dos observados' : '⭐ Observar'}</button><button class="btn ghost" data-act="tw-close-sel">Fechar</button></div>`}
        ${tw.msg ? `<p class="banner" style="margin-top:10px">${esc(tw.msg)}</p>` : ''}</div>`;
    } else if (tw.msg) detail = `<p class="banner" style="margin-bottom:10px">${esc(tw.msg)}</p>`;
    body = `${detail}<div class="mk-tools"><button class="icon-btn ${tw.search ? 'on' : ''}" data-act="tw-search" aria-label="Pesquisar">🔍</button>
      <div class="opt-group" style="margin:0">${chips.map(([k, n]) => `<button class="opt small ${tw.pos === k ? 'on' : ''}" data-act="tw-pos" data-v="${k}">${n}</button>`).join('')}</div>
      <select data-tw="sort" aria-label="Ordenar"><option value="ovr" ${tw.sort === 'ovr' ? 'selected' : ''}>Maior overall</option><option value="high" ${tw.sort === 'high' ? 'selected' : ''}>Maior valor</option><option value="low" ${tw.sort === 'low' ? 'selected' : ''}>Menor valor</option></select></div>
      ${tw.search ? '<input type="text" id="tw-q" data-tw="q" class="mk-q" placeholder="Pesquisar jogador ou clube..." autocomplete="off" value="' + esc(tw.q) + '">' : ''}
      <div id="mk-list">${twListHTML(c)}</div>`;
  } else if (tw.tab === 'sq') {
    const order = { GK: 0, DEF: 1, MID: 2, ATT: 3 };
    const mine = [...me.players].sort((a, b) => order[a.pos] - order[b.pos] || b.ovr - a.ovr);
    const sel = tw.my && mine.find(p => p.id === tw.my);
    let detail = '';
    if (sel) {
      const listed = tw.listed[sel.id];
      const clubs = (tw.loanPick === sel.id) ? c.teams.filter(t => t.id !== c.teamId && t.players.length < SQUAD_MAX).sort(() => rnd() - 0.5).slice(0, 4) : [];
      detail = `<div class="card tw-detail"><div class="tw-head"><span class="sq-av">${avatarHTML(sel.name, me, sel.id, 'lg')}</span>
        <div><strong class="sc-leadname">${esc(sel.name)}</strong><br><span class="muted">${POS_LABEL[sel.pos]} • Overall ${sel.ovr}</span><br><span class="muted">Valor de mercado: <b style="color:var(--chalk)">${fmtM(playerValue(sel))}</b></span>
        ${listed ? `<br><span class="tag gold">À venda por ${fmtM(listed)}</span>` : ''}${sel.loan ? `<br><span class="tag">Emprestado de ${esc((CT(c, sel.loan.from) || {}).name || '')}</span>` : ''}</div></div>
        ${closed ? '<p class="muted">A janela está encerrada.</p>' : `<div class="btn-row">
          ${sel.loan && sel.loan.from !== c.teamId ? '<span class="muted">Jogador emprestado ao seu clube: ele volta ao dono no fim da temporada.</span>' : (listed ? '<button class="btn" data-act="tw-unlist" data-id="' + sel.id + '">Tirar da lista de venda</button>' : '<button class="btn primary" data-act="tw-sell" data-id="' + sel.id + '">Colocar à venda</button>')}
          ${sel.loan && sel.loan.from !== c.teamId ? '' : '<button class="btn" data-act="tw-loanout" data-id="' + sel.id + '">Oferecer por empréstimo</button>'}
          <button class="btn ghost" data-act="tw-my-close">Fechar</button></div>
          ${clubs.length ? `<p class="muted" style="margin-top:8px">Escolha o clube:</p><div class="res-list">${clubs.map(t => `<button class="mk-row" data-act="tw-loanto" data-id="${sel.id}" data-club="${t.id}"><span class="sq-av">${badge(t)}</span><span class="mk-info"><span class="sq-name">${esc(t.name)}</span><span class="mk-sub">Overall ${teamOvr(t)}</span></span><b></b><span class="mk-val">+${fmtM(Math.max(0.1, playerValue(sel) * 0.04))}</span></button>`).join('')}</div>` : ''}`}
        ${tw.msg ? `<p class="banner" style="margin-top:10px">${esc(tw.msg)}</p>` : ''}</div>`;
    } else if (tw.msg) detail = `<p class="banner" style="margin-bottom:10px">${esc(tw.msg)}</p>`;
    body = detail + `<p class="muted" style="margin-bottom:8px">Toque em um jogador para vender ou emprestar.</p>` + mine.map(p => {
      const tag = tw.listed[p.id] ? '<span class="tag gold">À venda</span>' : p.loan ? '<span class="tag">Emprestado</span>' : '';
      return `<button class="mk-row" data-act="tw-my" data-id="${p.id}"><span class="sq-av">${avatarHTML(p.name, me, p.id)}</span><span class="mk-info"><span class="sq-name">${esc(p.name)}</span><span class="mk-sub">${POS_LABEL[p.pos]} ${tag}</span></span><b class="mk-ovr">${p.ovr}</b><span class="mk-val">${fmtM(playerValue(p))}</span></button>`;
    }).join('');
  } else if (tw.tab === 'off') {
    const offers = tw.offers.map(o => {
      const f = twFind(c, o.pid), buyer = CT(c, o.from);
      if (!f) return '';
      return `<div class="card"><div class="tw-head"><span class="sq-av">${avatarHTML(f.p.name, me, f.p.id)}</span><div><strong>${esc(f.p.name)}</strong><br>${badge(buyer)} <span class="muted"><span class="tn">${esc(buyer.name)}</span></span></div></div>
        <p style="margin-top:8px">${o.loan ? 'Proposta de empréstimo' : 'Proposta de compra'}: <b>${fmtM(o.fee)}</b></p>
        <div class="btn-row"><button class="btn primary" data-act="tw-accept" data-id="${o.id}">Aceitar</button><button class="btn ghost" data-act="tw-reject" data-id="${o.id}">Recusar</button></div></div>`;
    }).join('');
    const rum = tw.rumors.map(r => { const f = twFind(c, r.pid), t = CT(c, r.club); if (!f || f.t !== me) return ''; return `<div class="res"><span>${badge(t)} <span class="tn">${esc(t.name)}</span></span><span class="muted">${esc(f.p.name)}</span><span class="r muted">Dia ${r.day}</span></div>`; }).join('');
    body = `<h3 style="font-family:var(--display);font-size:24px;margin-bottom:8px">Propostas recebidas</h3>${offers || '<p class="muted">Nenhuma proposta no momento. Coloque jogadores à venda para receber ofertas.</p>'}
      <h3 style="font-family:var(--display);font-size:24px;margin:16px 0 8px">Possíveis interesses</h3><div class="res-list">${rum || '<p class="muted">Nenhum clube sondou seus jogadores ainda.</p>'}</div>`;
  } else if (tw.tab === 'news') {
    body = tw.news.length ? `<div class="res-list">${tw.news.map(n => `<div class="news-row"><span class="tag">Dia ${n.day}</span><span>${esc(twFmt(n.txt))}</span></div>`).join('')}</div>` : '<p class="muted">Sem notícias.</p>';
  } else {
    const prog = c.progress || [];
    body = `<div class="card"><h3>Orçamento: ${fmtM(c.budget)}</h3><p class="muted">Receitas da temporada: ${fmtM(tw.income || 0)} • Elenco: ${me.players.length} jogadores</p>
      <p style="margin-top:6px">À venda: <b>${Object.keys(tw.listed).length}</b> • Propostas: <b>${nOff}</b> • Observados: <b>${tw.watch.length}</b></p></div>
      <div class="card"><h3>Maiores variações do seu elenco</h3>${prog.length ? prog.map(p => `<p>${POS_LABEL[p.pos]} ${esc(p.name)}: ${p.from} → <b style="color:${p.to > p.from ? 'var(--grass)' : 'var(--loss)'}">${p.to}</b></p>`).join('') : '<p class="muted">Sem mudanças.</p>'}</div>
      <p class="muted" style="margin-top:8px">Use Mercado para comprar ou pedir jogadores por empréstimo, Meu elenco para vender, e avance os dias para receber propostas e ver os negócios dos outros clubes.</p>`;
  }
  $('#screen-season').innerHTML = `
    <div class="panel-head"><h2>Janela de transferências</h2><p>Dia ${tw.day} de ${TW_DAYS}${closed ? ' • encerrada' : ''}</p></div>
    <div class="tw-bar"><span><b>${fmtM(c.budget)}</b><small class="muted"> orçamento</small></span><span><b>${me.players.length}</b><small class="muted"> jogadores</small></span></div>
    <div class="tabs" role="tablist">${tabs.map(([k, n]) => `<button class="tab ${tw.tab === k ? 'on' : ''}" data-act="tw-tab" data-v="${k}">${n}${k === 'off' && nOff ? ` (${nOff})` : ''}</button>`).join('')}</div>
    ${body}
    <div class="btn-row" style="margin-top:16px">
      ${closed ? '' : '<button class="btn" data-act="tw-day">Avançar 1 dia</button><button class="btn" data-act="tw-day5">Avançar 5 dias</button>'}
      <button class="btn primary" data-act="tw-end">Encerrar janela e começar a temporada ${c.season + 1}</button></div>`;
  show('season');
}

function renderSeasonEnd() {
  const c = career;
  if (c.stage === 'summary') {
    const champ = CT(c, c.summary.champ), pos = c.summary.pos, d = c.summary.delta;
    const msg = pos === 1 ? 'Campeão! A diretoria está nas nuvens.' : pos <= 3 ? 'Ótima campanha. A diretoria aprovou.' : d < 0 ? 'Campanha ruim. A diretoria está insatisfeita.' : 'Campanha regular. A diretoria espera mais na próxima.';
    $('#screen-season').innerHTML = `
      <div class="panel-head"><h2>Fim da temporada ${c.season}</h2></div>
      <div class="card"><div class="who" style="display:flex;gap:14px;align-items:center">${badge(champ, true)}<div><span class="muted">Campeão</span><br><strong style="font-family:var(--display);font-size:30px">${esc(champ.name)}</strong></div></div>
        <p style="margin-top:14px">Você terminou em <b>${pos}º lugar</b>. ${msg} <span class="tag ${d > 0 ? 'ok' : d < 0 ? 'bad' : ''}">Confiança ${d > 0 ? '+' : ''}${d}</span></p></div>
      <div style="margin-top:12px">${tableHTML(c)}</div>
      <div class="btn-row"><button class="btn primary" data-act="se-next">Evolução e mercado</button></div>`;
  } else {
    renderTransfer();
    return;
    const prog = c.progress || [];
    $('#screen-season').innerHTML = `
      <div class="panel-head"><h2>Mercado da temporada ${c.season + 1}</h2><p>Os jogadores evoluíram (ou caíram de rendimento) no intervalo. Contrate um reforço: ele substitui o jogador mais fraco da mesma posição.</p></div>
      <div class="card"><h3>Maiores variações do seu elenco</h3>
        ${prog.length ? prog.map(p => `<p>${POS_LABEL[p.pos]} ${esc(p.name)}: ${p.from} → <b style="color:${p.to > p.from ? 'var(--grass)' : 'var(--loss)'}">${p.to}</b></p>`).join('') : '<p class="muted">Sem mudanças.</p>'}</div>
      <div class="card"><h3>Reforços disponíveis</h3><div class="offers">
        ${(c.offers || []).map(o => {
          const out = CT(c, c.teamId).players.filter(p => p.pos === o.pos).sort((a, b) => a.ovr - b.ovr)[0];
          return `<div class="team-card"><span class="tag gold">${POS_LABEL[o.pos]}</span><strong>${esc(o.name)}</strong><span>Overall <b>${o.ovr}</b></span>
            <span class="muted">${out ? 'Sai: ' + esc(out.name) + ' (' + out.ovr + ')' : 'Entra no elenco'}</span>
            <button class="btn primary small" data-act="se-sign" data-id="${o.id}">Contratar</button></div>`;
        }).join('')}</div></div>
      <div class="btn-row"><button class="btn ghost" data-act="se-skip">Seguir sem contratar</button></div>`;
  }
  show('season');
}

function renderFired() {
  const c = career;
  $('#screen-season').innerHTML = `
    <div class="panel-head"><h2>Você foi demitido</h2><p>A diretoria perdeu a paciência com ${esc(c.manager)} após ${c.season} temporada${c.season > 1 ? 's' : ''}. Todo técnico tem uma segunda chance.</p></div>
    <div class="btn-row"><button class="btn primary" data-act="go-career-new">Começar nova carreira</button><button class="btn ghost" data-act="menu">Voltar ao menu</button></div>`;
  show('season');
}

const inPool = (t, pool) => pool === 'all' || (pool === 'BR' ? t.reg === 'BR' : t.reg !== 'BR');
function poolList() { return db.teams.filter(t => inPool(t, cn.pool)); }
function leagueSize() {
  const n = poolList().length;
  return Math.max(4, Math.min(cn.size, n - (n % 2)));
}

function coachPickerHTML() {
  const sel = db.teams.find(t => t.id === (cn.coachTeam || cn.teamId)) || db.teams[0];
  const clubT = db.teams.find(t => t.id === cn.teamId) || db.teams[0];
  const modes = [['mine', 'Criar o meu'], ['pick', 'Escolher um treinador']];
  const grp = (label, list) => list.length ? `<optgroup label="${label}">${list.map(t => `<option value="${t.id}" ${t.id === sel.id ? 'selected' : ''}>${esc(t.coach.name)} • ${esc(t.name)} (nível ${t.coach.ovr})</option>`).join('')}</optgroup>` : '';
  const body = cn.coachMode === 'mine' ? `
    <div class="coach-head">${faceHTML(cn.manager || 'Você', clubT, cn.photo, 'md')}
      <div><button class="btn ghost small" data-act="cn-photo">Enviar minha foto</button>
      <div class="coach-line" style="margin-top:6px">Treinador atual do ${esc(clubT.name)}: ${coachFace(clubT)}<span>${esc(clubT.coach.name)}</span></div></div></div>
    <div class="grid-2" style="max-width:520px">
      <label class="f">Seu nome de técnico<input type="text" id="cn-name" data-cn="manager" value="${esc(cn.manager)}" maxlength="22" placeholder="Ex.: Tite Júnior"></label>
      <label class="f">Estilo<select data-cn="style">${Object.entries(TACTICS).map(([v, n]) => `<option value="${v}" ${v === cn.style ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="f">Formação favorita<select data-cn="form">${AI_FORMS.map(f => `<option ${f === cn.form ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
    </div>
    <p class="muted" style="margin-top:6px">Treinador novato (nível 68). Ele evolui conforme os resultados.</p>` : `
    <label class="f" style="max-width:520px">Treinador<select data-cn="coachTeam">${grp('Brasil', db.teams.filter(t => t.reg === 'BR'))}${grp('Europa', db.teams.filter(t => t.reg === 'EU'))}${grp('Outros', db.teams.filter(t => t.reg !== 'BR' && t.reg !== 'EU'))}</select></label>
    <div class="coach-head" style="margin-top:10px">${coachFace(sel, 'md')}<div><strong>${esc(sel.coach.name)}</strong><br><span class="muted">${esc(sel.name)} • nível ${sel.coach.ovr} • ${sel.coach.form} • ${TACTICS[sel.coach.style].toLowerCase()}</span></div></div>
    <p class="muted" style="margin-top:6px">Se ele vier de outro clube, esse clube fica com o treinador do seu.</p>`;
  return `<p class="muted">Treinador</p>
    <div class="opt-group">${modes.map(([k, n]) => `<button class="opt ${cn.coachMode === k ? 'on' : ''}" data-act="cn-coach-mode" data-v="${k}">${n}</button>`).join('')}</div>
    <div style="margin-bottom:14px">${body}</div>`;
}

function compDesc(type, part) {
  const field = part.n >= 24 ? 16 : 8, d = field / 2, m = field / 2;
  const base = `Novo formato: fase de liga única, com 8 jogos contra 8 adversários diferentes (4 em casa e 4 fora). Os ${d} primeiros vão direto às ${KO_NAMES[field].toLowerCase()}; do ${d + 1}º ao ${d + 2 * m}º jogam playoff em ida e volta. Depois, mata-mata até a final.`;
  return base + (type === 'ucl' ? ` Participam os ${part.n} melhores times europeus.` : ` Participam ${part.n} times: os europeus seguintes no ranking e clubes brasileiros convidados para completar.`);
}

function renderCareerNew() {
  const isComp = cn.comp && cn.comp !== 'liga';
  const part = isComp ? compParticipants(cn.comp) : null;
  const list = isComp ? part.teams : poolList();
  if (!cn.teamId || !list.find(t => t.id === cn.teamId)) cn.teamId = (list[0] || db.teams[0]).id;
  const bad = isComp ? !part.ok : list.length < 4;
  const pools = [['all', 'Brasil + Europa'], ['BR', 'Só Brasil'], ['EU', 'Só Europa']];
  const comps = [['liga', 'Liga (todos contra todos)'], ['ucl', 'Champions League'], ['uel', 'Europa League']];
  const nTeams = isComp ? list.length : leagueSize();
  $('#screen-career-new').innerHTML = `
    <div class="panel-head"><h2>Nova carreira</h2><p>Escolha seu treinador, a competição e o clube.</p></div>
    ${coachPickerHTML()}
    <p class="muted">Competição</p>
    <div class="opt-group">${comps.map(([k, n]) => `<button class="opt ${cn.comp === k ? 'on' : ''}" data-act="cn-comp" data-v="${k}">${n}</button>`).join('')}</div>
    ${isComp ? `<p class="muted" style="margin-bottom:12px">${compDesc(cn.comp, part)}</p>` : `
    <p class="muted">Times no campeonato</p>
    <div class="opt-group">${pools.map(([k, n]) => `<button class="opt ${cn.pool === k ? 'on' : ''}" data-act="cn-pool" data-v="${k}">${n}</button>`).join('')}</div>
    <p class="muted">Tamanho da liga (mais times = temporada mais longa)</p>
    <div class="opt-group">${[8, 12, 16, 20].map(n => `<button class="opt ${cn.size === n ? 'on' : ''}" data-act="cn-size" data-v="${n}">${n} times • ${(n - 1) * 2} rodadas</button>`).join('')}</div>`}
    <p class="muted" style="margin-bottom:8px">${isComp ? 'Seu clube entre os participantes.' : 'Seu clube. Os outros times são sorteados entre os disponíveis.'}</p>
    <div class="team-grid">${list.map(t => `<button class="team-card ${t.id === cn.teamId ? 'on' : ''}" data-act="cn-pick" data-id="${t.id}">
      ${badge(t)}<strong>${esc(t.name)}</strong><span class="muted">Overall ${teamOvr(t)}</span>
      <span class="coach-line">${coachFace(t)}<span>Téc. ${esc(t.coach.name)}</span></span></button>`).join('')}</div>
    ${bad ? `<p class="banner" style="margin-top:14px">${isComp ? 'São necessários ao menos 12 times para essa competição. Adicione times no Modo Editar.' : 'Poucos times nesta seleção (mínimo 4). Escolha outra opção ou adicione times no Modo Editar.'}</p>` : ''}
    <div class="btn-row"><button class="btn primary" data-act="cn-start" ${bad ? 'disabled' : ''}>${isComp ? 'Começar ' + COMP_NAMES[cn.comp] : 'Começar carreira'} (${nTeams} times)</button></div>`;
  show('career-new');
}

function openCareer() {
  if (!career) return;
  if (career.fired) renderFired();
  else if (career.stage) renderSeasonEnd();
  else renderCareer();
}

/* ==========================================================
   IMPORTAR TIME DO FOTMOB
   ========================================================== */
const phStatus = msg => { const el = $('#ph-status'); if (el) el.textContent = msg; };

/* Copia para as carreiras em andamento as fotos que o time-base já tem (por nome) */
function syncCareerPhotos() {
  if (!career) return;
  const m = {};
  db.teams.forEach(t => [...t.players, t.coach].forEach(x => { if (x && x.photo) m[normName(x.name)] = x.photo; }));
  let changed = false;
  career.teams.forEach(t => [...t.players, t.coach].forEach(x => {
    const src = x && m[normName(x.name)];
    if (src && (!x.photo || (isUrlPhoto(x.photo) && isLocalPhoto(src)))) { x.photo = src; changed = true; }
  }));
  if (changed) saveCareer();
}

const fmStatus = msg => { const el = $('#fm-status'); if (el) el.textContent = msg; };

function fmWalk(node, visit, depth = 0, budget = { n: 0 }) {
  if (!node || typeof node !== 'object' || depth > 14 || budget.n++ > 60000) return;
  if (visit(node) === true) return true;
  for (const k of Object.keys(node)) { if (fmWalk(node[k], visit, depth + 1, budget) === true) return true; }
}

const fmPhoto = id => (id ? `https://images.fotmob.com/image_resources/playerimages/${id}.png` : null);

function fmGroupsFromJSON(data) {
  let groups = null, name = null, country = null;
  fmWalk(data, o => {
    if (!groups && Array.isArray(o) && o.length >= 2 && o.every(g => g && typeof g.title === 'string' && Array.isArray(g.members))) { groups = o; }
    if (!name && o.details && typeof o.details.name === 'string') { name = o.details.name; country = o.details.country || o.details.countryName || null; }
    return !!(groups && name);
  });
  if (!groups) return null;
  const info = { name, country, coach: null, players: [] };
  groups.forEach(g => {
    const t = g.title.toLowerCase();
    const pos = /coach|manager|técnico|tecnico/.test(t) ? 'coach' : /keeper|goal|gole/.test(t) ? 'GK' : /defend|defes/.test(t) ? 'DEF' : /mid|meio|meia/.test(t) ? 'MID' : /attack|forward|ataq/.test(t) ? 'ATT' : null;
    if (!pos) return;
    g.members.forEach(m => {
      if (!m || typeof m.name !== 'string') return;
      if (pos === 'coach') { if (!info.coach) info.coach = { name: m.name, photo: fmPhoto(m.id) }; return; }
      let v = Number(m.transferValue || m.marketValue || m.value || 0);
      if (v > 0 && v < 1000) v *= 1e6;
      info.players.push({ pos, name: m.name, value: v > 0 ? v : null, photo: fmPhoto(m.id) });
    });
  });
  return info;
}

function fmParseText(text) {
  const lines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const SEC = [[/^(técnico|tecnico|coach|manager|entrenador)\b/i, 'coach'], [/^(goleiros|goalkeepers|keepers|porteros)\b/i, 'GK'], [/^(defensores|zagueiros|laterais|defenders|defensas)\b/i, 'DEF'],
    [/^(meio-campistas|meio-campo|meias|volantes|midfielders|centrocampistas)\b/i, 'MID'], [/^(atacantes|attackers|forwards|delanteros)\b/i, 'ATT']];
  const SKIP = /^(camisa|idade|age|shirt|valor|value|nome|name|jogador|player|país|country|pos\.?|lesionado|injured)$/i;
  const isNum = l => /^[\d.,]+$/.test(l) || /^[€$£]?\s?[\d.,]+\s?(mi|m|k|mil|b)?\.?\s?[€]?$/i.test(l);
  const sections = {};
  let cur = null;
  lines.forEach(l => {
    const sec = SEC.find(([re]) => re.test(l));
    if (sec && l.split(' ').length <= 4) { cur = sec[1]; sections[cur] = sections[cur] || []; return; }
    if (cur && !SKIP.test(l)) sections[cur].push(l);
  });
  const names = list => {
    const out = []; let i = 0;
    while (i < list.length) {
      const l = list[i];
      if (isNum(l)) { i++; continue; }
      if (/[\t|]/.test(l)) { const c = l.split(/[\t|]/).map(x => x.trim()).find(x => /[A-Za-zÀ-ÿ]/.test(x) && !isNum(x)); if (c) out.push(c); i++; continue; }
      const n1 = list[i + 1], n2 = list[i + 2];
      if (n1 !== undefined && !isNum(n1) && n2 !== undefined && isNum(n2)) { out.push(l); i += 2; }
      else if (n1 !== undefined && isNum(n1)) { out.push(l); i += 1; }
      else i++;
    }
    return out;
  };
  const info = { name: null, country: null, coach: null, players: [] };
  const cn = names(sections.coach || []);
  if (cn.length) info.coach = { name: cn[0] };
  ['GK', 'DEF', 'MID', 'ATT'].forEach(pos => names(sections[pos] || []).forEach(n => info.players.push({ pos, name: n, value: null })));
  if (info.players.length < 5) return null;
  return info;
}

async function fmFetchInfo(url) {
  const id = (url.match(/teams\/(\d+)/) || [])[1];
  if (!id) throw new Error('Link inválido. Use um link como fotmob.com/teams/8514/squad/santos');
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url.replace(/^\/+/, '');
  const enc = encodeURIComponent(url);
  const routes = [
    ['direto', url, 'html'],
    ['allorigins', `https://api.allorigins.win/raw?url=${enc}`, 'html'],
    ['allorigins-json', `https://api.allorigins.win/get?url=${enc}`, 'json'],
    ['corsproxy', `https://corsproxy.io/?url=${enc}`, 'html'],
    ['codetabs', `https://api.codetabs.com/v1/proxy?quest=${enc}`, 'html'],
    ['thingproxy', `https://thingproxy.freeboard.io/fetch/${url}`, 'html']
  ];
  const attempt = async ([label, u, kind]) => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 14000);
    try {
      const r = await fetch(u, { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      let html = await r.text();
      if (kind === 'json') html = JSON.parse(html).contents || '';
      const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) throw new Error('resposta sem dados do time');
      const info = fmGroupsFromJSON(JSON.parse(m[1]));
      if (!info) throw new Error('elenco não encontrado');
      if (!info.name) { const tt = html.match(/<title>([^<]+)<\/title>/); if (tt) info.name = tt[1].split(' - ')[0].trim(); }
      return info;
    } catch (e) {
      throw new Error(label + ': ' + (e.name === 'AbortError' ? 'tempo esgotado' : (e.message || 'falhou')));
    } finally { clearTimeout(timer); }
  };
  const any = ps => (Promise.any ? Promise.any(ps) : new Promise((res, rej) => {
    let n = ps.length; const errors = [];
    ps.forEach(p => p.then(res, e => { errors.push(e); if (--n === 0) rej({ errors }); }));
  }));
  try {
    return await any(routes.map(attempt));
  } catch (agg) {
    const lines = (agg.errors || []).map(e => '• ' + e.message).join('\n');
    throw new Error('Não consegui ler esse link.\n' + lines +
      '\nSe tudo disser "Failed to fetch", o app pode estar sem permissão de INTERNET (confira nas opções do gerador de APK) ou sem conexão. Enquanto isso, use "Colar texto da página".');
  }
}

function fmBuildPlayers(info, level, maxN, withPhoto) {
  const quota = { GK: 2, DEF: 7, MID: 7, ATT: 6 };
  let list = info.players;
  if (maxN < 99) {
    list = [];
    POS.forEach(pos => {
      const g = info.players.filter(p => p.pos === pos);
      if (g.some(p => p.value)) g.sort((a, b) => (b.value || 0) - (a.value || 0));
      list.push(...g.slice(0, quota[pos]));
    });
  }
  return list.map(p => ({
    id: uid(), name: p.name.slice(0, 24), pos: p.pos,
    ...(withPhoto && p.photo ? { photo: p.photo } : {}),
    ovr: p.value ? clamp(Math.round(62 + 5.1 * Math.log(Math.max(p.value, 3e5) / 5e5)), 48, 92) : clamp(level + ri(-4, 4), 45, 92)
  }));
}

async function fmImport(mode, fromText) {
  const level = +$('#fm-lvl').value, maxN = +$('#fm-count').value, withPhoto = $('#fm-photos').checked, offline = $('#fm-offline').checked;
  try {
    let info;
    if (fromText) {
      info = fmParseText($('#fm-text').value || '');
      if (!info) throw new Error('Não encontrei jogadores nesse texto. Copie a aba "Equipe" inteira.');
    } else {
      const url = ($('#fm-url').value || '').trim();
      if (!url) throw new Error('Cole o link do time primeiro.');
      fmStatus('Buscando no FotMob (testando vários caminhos)...');
      info = await fmFetchInfo(url);
    }
    const players = fmBuildPlayers(info, level, maxN, withPhoto);
    if (players.length < 11) throw new Error('Vieram menos de 11 jogadores. Tente "Todos do elenco" ou confira o link.');
    const old = mode === 'update' ? curEdit() : null;
    const photos = {};
    if (old) old.players.forEach(p => { if (p.photo) photos[normName(p.name)] = p.photo; });
    players.forEach(p => { const ex = photos[normName(p.name)]; if (ex && (isLocalPhoto(ex) || !p.photo)) p.photo = ex; });
    const sameCoach = old && info.coach && old.coach && normName(old.coach.name) === normName(info.coach.name);
    const coach = {
      name: info.coach ? info.coach.name.slice(0, 26) : (old ? old.coach.name : 'Treinador'),
      ovr: sameCoach || !info.coach ? (old ? old.coach.ovr : 65) : 70,
      form: old ? old.coach.form : '4-4-2', style: old ? old.coach.style : 'balanced',
    };
    const newCP = withPhoto && info.coach && info.coach.photo ? info.coach.photo : null;
    const oldCP = sameCoach && old.coach.photo ? old.coach.photo : null;
    const cp = oldCP && (isLocalPhoto(oldCP) || !newCP) ? oldCP : newCP;
    if (cp) coach.photo = cp;
    let target;
    if (old) { old.players = players; old.coach = coach; old.src = 'fotmob'; target = old; }
    else {
      const nm = (info.name || 'Novo Time').slice(0, 26);
      target = { id: 't' + Date.now().toString(36), reg: /bra/i.test(info.country || '') ? 'BR' : 'EU', src: 'fotmob', name: nm, short: nm.replace(/[^A-Za-zÀ-ÿ]/g, '').slice(0, 3).toUpperCase() || 'NOV', c1: '#1d6fd6', c2: '#ffffff', players, coach };
      db.teams.push(target); ed.id = target.id;
    }
    saveTeams();
    let extra = '';
    if (withPhoto && offline) {
      fmStatus('Baixando fotos para usar sem internet...');
      const r = await phDownloadTeam(target, (d, n) => fmStatus(`Baixando fotos ${d}/${n}...`));
      saveTeams(); syncCareerPhotos();
      if (r.total) extra = ` Fotos salvas no aparelho: ${r.ok}/${r.total}.`;
    }
    renderEdit();
    toast(old ? `${target.name} atualizado: ${players.length} jogadores e treinador ${coach.name}.${extra}` : `${target.name} criado: ${players.length} jogadores. Ajuste sigla e cores.${extra}`);
  } catch (e) {
    fmStatus(e.message || 'Não foi possível importar.');
    if (!fromText) { const p = $('#fm-paste'); if (p) p.classList.remove('hidden'); }
  }
}

/* ----- Substituições ----- */
function renderSubs() {
  if (!M) return;
  const el = $('#subs-panel'), m = M.m;
  if (!M.subSide) M.subSide = M.control[0];
  const s = m.sides[M.subSide];
  const tabs = M.control.length > 1 ? `<div class="seg-group" style="margin-bottom:8px">${M.control.map(sd => `<button class="seg ${sd === M.subSide ? 'on' : ''}" data-act="m-sub-side" data-v="${sd}">${esc(m.sides[sd].team.short)}</button>`).join('')}</div>` : '';
  const outP = M.subOut ? s.lineup.find(e => e.id === M.subOut) : null;
  const tired = p => (p.pos === 'GK' ? 0 : Math.round(clamp(((p.mins || 0) - 55) * 3, 0, 100)));
  const rowsOut = s.lineup.filter(p => !p.off).map(p => `<button class="sub-row" data-act="m-sub-out" data-id="${p.id}">
    <span class="sub-pos">${POS_LABEL[p.pos]}</span><span class="sub-name">${esc(p.name)}${p.yc ? ' 🟨' : ''}</span><b>${p.ovr}</b>
    <span class="sub-tired" title="Cansaço"><i style="width:${tired(p)}%"></i></span></button>`).join('');
  const rowsIn = s.bench.map(p => {
    const bad = (p.pos === 'GK') !== (outP && outP.pos === 'GK');
    return `<button class="sub-row" data-act="m-sub-in" data-id="${p.id}" ${bad ? 'disabled' : ''}><span class="sub-pos">${POS_LABEL[p.pos]}</span><span class="sub-name">${esc(p.name)}</span><b>${p.ovr}</b><span></span></button>`;
  }).join('');
  const left = 5 - s.subs;
  el.innerHTML = `<div class="card"><h3>Substituições de ${esc(s.team.name)}: ${s.subs}/5</h3>${tabs}
    ${left <= 0 ? '<p class="muted">Todas as substituições já foram usadas.</p>'
      : M.subOut ? `<p class="muted">Quem entra no lugar de <b style="color:var(--chalk)">${esc(outP ? outP.name : '')}</b>? (goleiro só troca com goleiro)</p>${rowsIn || '<p class="muted">Banco vazio.</p>'}`
      : `<p class="muted">Toque em quem vai sair. A barra mostra o cansaço.</p>${rowsOut}`}
    <div class="btn-row">${M.subOut ? '<button class="btn ghost" data-act="m-sub-back">Voltar</button>' : ''}<button class="btn" data-act="m-subs-close">Fechar</button></div></div>`;
}

function closeSubs() {
  const p = $('#subs-panel');
  if (!M || p.classList.contains('hidden')) return;
  p.classList.add('hidden');
  if (!M.wasPaused && !M.ended && !(M.online && M.htWait)) { M.paused = false; setPauseBtn(); schedule(250); }
}

/* ==========================================================
   MODO ONLINE (sala + código)
   Partida determinística: os dois aparelhos rodam o mesmo jogo com a mesma semente.
   As mensagens passam por um servidor público de mensagens (ntfy.sh por padrão).
   ========================================================== */
const NET_DEFAULT = 'https://ntfy.sh';
const POSC = { GK: 'G', DEF: 'D', MID: 'M', ATT: 'A' }, CPOS = { G: 'GK', D: 'DEF', M: 'MID', A: 'ATT' };
const net = {
  code: null, role: null, me: Math.random().toString(36).slice(2, 10), seq: 0, es: null, seen: new Set(),
  status: '', error: '', name: '', my: { teamId: null, form: '4-4-2', tac: 'balanced', ready: false },
  opp: null, guestId: null, oppHt: null, myHt: false, inMatch: false, round: 0, mySubs: []
};
const netServer = () => String(store.get('mm_server') || NET_DEFAULT).replace(/\/+$/, '');
const netTopic = code => 'mmgame-' + String(code).toLowerCase();
const netMyTeam = () => teamById(net.my.teamId) || db.teams[0];
const netRender = () => { if (current === 'online') renderOnline(); };

function netPack(team) {
  const quota = { GK: 2, DEF: 6, MID: 6, ATT: 5 }, pl = [];
  POS.forEach(pos => team.players.filter(p => p.pos === pos).sort((a, b) => b.ovr - a.ovr).slice(0, quota[pos]).forEach(p => pl.push([POSC[pos], p.name, p.ovr])));
  const c = team.coach || {};
  return { n: team.name, s: team.short, a: team.c1, b: team.c2, k: [c.name || 'Treinador', c.ovr || 65, c.form || '4-4-2', c.style || 'balanced'], p: pl };
}
function netUnpack(p, photoFrom) {
  if (!p || !Array.isArray(p.p) || p.p.length < 11 || p.p.length > 30) throw new Error('time inválido');
  const k = p.k || [];
  const t = {
    id: 'net', name: String(p.n || 'Time').slice(0, 26), short: String(p.s || 'TIM').slice(0, 3).toUpperCase(),
    c1: hexOk(p.a, '#ffffff'), c2: hexOk(p.b, '#000000'),
    coach: { name: String(k[0] || 'Treinador').slice(0, 26), ovr: clamp(parseInt(k[1]) || 65, 40, 99), form: FORMATIONS[k[2]] ? k[2] : '4-4-2', style: TACTICS[k[3]] ? k[3] : 'balanced' },
    players: p.p.map((x, i) => ({ id: 'o' + i, pos: CPOS[x[0]] || 'MID', name: String(x[1]).slice(0, 24), ovr: clamp(parseInt(x[2]) || 50, 40, 99) }))
  };
  if (photoFrom) {
    const m = {};
    photoFrom.players.forEach(pl => { if (pl.photo) m[normName(pl.name)] = pl.photo; });
    t.players.forEach(pl => { if (m[normName(pl.name)]) pl.photo = m[normName(pl.name)]; });
    if (photoFrom.coach && photoFrom.coach.photo) t.coach.photo = photoFrom.coach.photo;
  }
  return t;
}

async function netSend(k, data = {}) {
  try {
    await fetch(`${netServer()}/${netTopic(net.code)}`, { method: 'POST', body: JSON.stringify({ app: 'mm1', f: net.me, n: ++net.seq, k, ...data }) });
  } catch (e) { net.status = 'Não consegui enviar. Verifique a internet.'; netRender(); }
}
const netBroadcast = () => netSend('state', { role: net.role, name: net.name, team: netPack(netMyTeam()), form: net.my.form, tac: net.my.tac, ready: net.my.ready });

function netClose() { if (net.es) { try { net.es.close(); } catch (e) { /* ignora */ } net.es = null; } }
function netConnect() {
  netClose();
  net.status = 'Conectando...';
  try {
    const es = new EventSource(`${netServer()}/${netTopic(net.code)}/sse?since=all`);
    net.es = es;
    es.onopen = () => { net.status = 'Conectado à sala.'; netRender(); netBroadcast(); };
    es.onerror = () => { net.status = 'Reconectando...'; netRender(); };
    es.onmessage = ev => {
      let d, msg;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d.event && d.event !== 'message') return;
      try { msg = JSON.parse(d.message); } catch (e) { return; }
      try { netHandle(msg); } catch (e) { /* mensagem inválida */ }
    };
  } catch (e) { net.status = 'Este aparelho não suporta conexão em tempo real.'; }
  netRender();
}

function netHandle(msg) {
  if (!msg || msg.app !== 'mm1' || msg.f === net.me) return;
  const key = msg.f + ':' + msg.n;
  if (net.seen.has(key)) return;
  net.seen.add(key);
  switch (msg.k) {
    case 'state': {
      if (msg.role === net.role) return;
      if (net.role === 'host') {
        if (net.guestId && net.guestId !== msg.f) { netSend('full', { to: msg.f }); return; }
        net.guestId = msg.f;
      }
      const first = !net.opp;
      net.opp = {
        id: msg.f, name: String(msg.name || 'Jogador').slice(0, 20), raw: msg.team, team: netUnpack(msg.team),
        form: FORMATIONS[msg.form] ? msg.form : '4-4-2', tac: TACTICS[msg.tac] ? msg.tac : 'balanced', ready: !!msg.ready
      };
      if (first) netBroadcast();
      netRender();
      if (net.role === 'host' && net.my.ready && net.opp.ready && !net.inMatch) netStart();
      break;
    }
    case 'start':
      if (net.role === 'guest' && net.opp && msg.f === net.opp.id && net.my.ready && !net.inMatch && msg.r > net.round) netBegin(msg);
      break;
    case 'ht':
      net.oppHt = { tac: TACTICS[msg.tac] ? msg.tac : 'balanced', subs: Array.isArray(msg.subs) ? msg.subs.slice(0, 5).filter(a => Array.isArray(a) && a.length === 2).map(a => [String(a[0]), String(a[1])]) : [] };
      netTryResume(); break;
    case 'full': if (msg.to === net.me) { net.error = 'A sala já tem dois jogadores.'; netLeave(true); renderOnline(); } break;
    case 'bye':
      if (net.opp && msg.f === net.opp.id) {
        net.opp = null; net.guestId = null; net.status = 'O outro jogador saiu da sala.'; netRender();
        if (M && M.online) toast('O outro jogador saiu da sala.');
      }
      break;
    default: break;
  }
}

function netStart() {
  net.inMatch = true; net.round++;
  const data = {
    r: net.round, seed: Math.floor(Math.random() * 2147483647),
    h: { team: netPack(netMyTeam()), form: net.my.form, tac: net.my.tac, name: net.name },
    a: { team: net.opp.raw, form: net.opp.form, tac: net.opp.tac, name: net.opp.name }
  };
  netSend('start', data);
  netBegin(data);
}

function netBegin(data) {
  net.inMatch = true; net.oppHt = null; net.myHt = false; net.mySubs = []; net.round = data.r;
  const mySide = net.role === 'host' ? 'h' : 'a';
  const home = netUnpack(data.h.team, mySide === 'h' ? netMyTeam() : null);
  const away = netUnpack(data.a.team, mySide === 'a' ? netMyTeam() : null);
  const seeded = mulberry32(data.seed);
  RNG = seeded;
  const m = createMatch(home, away, { var: true, hForm: data.h.form, hTac: data.h.tac, aForm: data.a.form, aTac: data.a.tac });
  startMatchUI(m, { control: [mySide], title: `Online • ${data.h.name} x ${data.a.name}`, online: true, noAI: true, speed: 2, onFinish: netAfterMatch });
  RNG = seeded; // startMatchUI zera o sorteador; retoma exatamente de onde o createMatch parou
}

function netHalftimeUI() {
  M.htWait = true; net.myHt = false; net.mySubs = [];
  const b = $('#halftime');
  b.innerHTML = 'Intervalo. Ajuste a tática e toque em Pronto.<br><button class="btn primary small" data-act="net-ht-ready" style="margin-top:8px">Pronto para o 2º tempo</button>';
  b.classList.remove('hidden');
  renderMatchTactics();
  netTryResume();
}
function netTryResume() {
  if (!M || !M.online || !M.htWait || !net.myHt || !net.oppHt) return;
  const mySide = M.control[0], opp = mySide === 'h' ? 'a' : 'h', m = M.m;
  if (m.sides[opp].tactic !== net.oppHt.tac) {
    setTactic(m, opp, net.oppHt.tac);
    addEv(m, 'info', opp, `${m.sides[opp].team.name} volta com postura ${TACTICS[net.oppHt.tac].toLowerCase()}.`);
  }
  (net.oppHt.subs || []).forEach(([o, i]) => makeSub(m, opp, o, i));
  net.oppHt = null; net.myHt = false; M.htWait = false; M.paused = false;
  $('#subs-panel').classList.add('hidden');
  $('#halftime').classList.add('hidden');
  setPauseBtn(); renderMatchTactics(); flushEvents(); schedule(400);
}
function netAfterMatch() {
  RNG = Math.random;
  net.inMatch = false; net.my.ready = false;
  if (net.opp) net.opp.ready = false;
  if (net.code) netBroadcast();
  renderOnline(); show('online');
}

function netLeave(silent) {
  if (net.code && !silent) netSend('bye');
  netClose();
  Object.assign(net, { code: null, role: null, seen: new Set(), opp: null, guestId: null, oppHt: null, myHt: false, inMatch: false, round: 0, status: '' });
  net.my.ready = false;
}

function renderOnline() {
  const el = $('#screen-online');
  if (!net.code) {
    el.innerHTML = `
      <div class="panel-head"><h2>Modo Online</h2><p>Jogue contra um amigo em outro aparelho. Um cria a sala e passa o código; o outro entra com ele. Os dois precisam de internet.</p></div>
      <div class="card">
        <label class="f">Seu nome<input type="text" id="net-name" maxlength="20" value="${esc(net.name || (career && career.manager) || 'Jogador')}"></label>
        <div class="btn-row"><button class="btn primary" data-act="net-create">Criar sala</button></div>
      </div>
      <div class="card">
        <h3>Entrar em uma sala</h3>
        <label class="f">Código da sala<input type="text" id="net-code" maxlength="8" placeholder="Ex.: K7M2QX" autocapitalize="characters" autocomplete="off"></label>
        <div class="btn-row"><button class="btn" data-act="net-join">Entrar</button></div>
      </div>
      ${net.error ? `<p class="banner">${esc(net.error)}</p>` : ''}
      <div class="card">
        <h3>Avançado</h3>
        <label class="f">Servidor de mensagens (compatível com ntfy)<input type="text" id="net-server" value="${esc(netServer())}"></label>
        <p class="muted" style="font-size:12px;margin-top:6px">As salas usam um servidor público gratuito. Qualquer pessoa que souber o código consegue entrar, então não compartilhe o código com desconhecidos.</p>
      </div>`;
    return;
  }
  const opp = net.opp, locked = net.my.ready;
  const dis = locked ? 'disabled' : '';
  el.innerHTML = `
    <div class="panel-head"><h2>Sala ${esc(net.code)}</h2><p>${esc(net.status || '')}</p></div>
    <div class="card">
      <label class="f">Código da sala (toque e segure para copiar)<input type="text" class="bigcode" readonly value="${esc(net.code)}"></label>
      <div class="btn-row"><button class="btn" data-act="net-share">Compartilhar código</button></div>
    </div>
    <div class="grid-2">
      <div class="card team-side">
        <div class="who">${badge(netMyTeam(), true)}<div><span class="muted">${esc(net.name)} (você)</span><br><strong>${esc(netMyTeam().name)}</strong></div></div>
        <label class="f">Time<select data-net="teamId" ${dis}>${teamOptions(net.my.teamId)}</select></label>
        <div class="grid-2">
          <label class="f">Formação<select data-net="form" ${dis}>${AI_FORMS.map(f => `<option ${f === net.my.form ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
          <label class="f">Tática<select data-net="tac" ${dis}>${Object.entries(TACTICS).map(([v, n]) => `<option value="${v}" ${v === net.my.tac ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        </div>
        <button class="btn ${locked ? '' : 'primary'}" data-act="net-ready">${locked ? 'Cancelar (estou pronto)' : 'Estou pronto'}</button>
      </div>
      ${opp ? `<div class="card team-side">
        <div class="who">${badge(opp.team, true)}<div><span class="muted">${esc(opp.name)}</span><br><strong>${esc(opp.team.name)}</strong></div></div>
        <div class="muted">Overall ${teamOvr(opp.team, opp.form)} • ${opp.form} • ${TACTICS[opp.tac]}</div>
        <div class="muted">Treinador: ${esc(opp.team.coach.name)}</div>
        ${opp.ready ? '<span class="tag ok">Pronto</span>' : '<span class="tag">Escolhendo...</span>'}
      </div>` : `<div class="card"><p class="muted">Aguardando o outro jogador entrar com o código <b>${esc(net.code)}</b>...</p></div>`}
    </div>
    <p class="muted" style="margin-top:12px">Quando os dois estiverem prontos, a partida começa sozinha. No intervalo, os dois ajustam a tática e tocam em Pronto.</p>
    <div class="btn-row"><button class="btn danger" data-act="net-leave">Sair da sala</button></div>`;
}

/* ==========================================================
   AÇÕES (cliques)
   ========================================================== */
const A = {
  menu() {
    if (M && !M.ended && !confirm('Sair da partida? O jogo atual será perdido.')) return;
    abortMatch();
    if (net.code) netLeave(); renderMenu(); show('menu');
  },
  'set-lang'(el) { setLang(el.dataset.v); },
  'cycle-lang'() { const k = Object.keys(LANGS); setLang(k[(k.indexOf(LANG) + 1) % k.length]); },
  'go-online'() { if (!navigator.onLine) return toast('O Modo Online precisa de internet. Os outros modos funcionam offline.'); renderOnline(); show('online'); },
  'net-create'() {
    net.name = ($('#net-name').value || '').trim().slice(0, 20) || 'Jogador';
    const sv = ($('#net-server') || {}).value; if (sv && sv !== netServer()) store.set('mm_server', sv.trim());
    const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    net.code = Array.from({ length: 6 }, () => alpha[Math.floor(Math.random() * alpha.length)]).join('');
    net.role = 'host'; net.error = '';
    net.my.teamId = (career && teamById(career.teamId) ? career.teamId : db.teams[0].id);
    const t = netMyTeam(); net.my.form = t.coach.form; net.my.tac = t.coach.style; net.my.ready = false;
    netConnect(); renderOnline();
  },
  'net-join'() {
    net.name = ($('#net-name').value || '').trim().slice(0, 20) || 'Jogador';
    const code = ($('#net-code').value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4) { toast('Digite o código da sala.'); return; }
    const sv = ($('#net-server') || {}).value; if (sv && sv !== netServer()) store.set('mm_server', sv.trim());
    net.code = code; net.role = 'guest'; net.error = '';
    net.my.teamId = (career && teamById(career.teamId) ? career.teamId : db.teams[0].id);
    const t = netMyTeam(); net.my.form = t.coach.form; net.my.tac = t.coach.style; net.my.ready = false;
    netConnect(); renderOnline();
  },
  'net-ready'() {
    net.my.ready = !net.my.ready;
    netBroadcast(); renderOnline();
    if (net.role === 'host' && net.my.ready && net.opp && net.opp.ready && !net.inMatch) netStart();
  },
  'net-leave'() { netLeave(); renderOnline(); },
  'net-share'() {
    const txt = `Entre na minha sala do Manager Mode: ${net.code}`;
    if (navigator.share) navigator.share({ text: txt }).catch(() => {});
    else toast('Toque e segure no código para copiar.');
  },
  'net-ht-ready'() {
    if (!M || !M.online || !M.htWait || net.myHt) return;
    net.myHt = true;
    netSend('ht', { tac: M.m.sides[M.control[0]].tactic, subs: net.mySubs });
    $('#subs-panel').classList.add('hidden');
    $('#halftime').textContent = 'Aguardando o outro jogador...';
    netTryResume();
  },
  'go-friendly'() { renderFriendly(); show('friendly'); },
  'go-edit'() { renderEdit(); show('edit'); },
  'go-career-new'() {
    if (career && !career.fired && !confirm('Já existe uma carreira salva. Começar uma nova apaga a anterior. Continuar?')) return;
    renderCareerNew();
  },
  'go-career-continue'() { openCareer(); },

  /* Amistoso */
  'fr-start'() { startFriendly(false); },
  'fr-instant'() { startFriendly(true); },
  'fr-swap'() { [fr.h, fr.a] = [fr.a, fr.h]; [fr.hForm, fr.aForm] = [fr.aForm, fr.hForm]; [fr.hTac, fr.aTac] = [fr.aTac, fr.hTac]; renderFriendly(); },
  'fr-random'() {
    const ids = db.teams.map(t => t.id).sort(() => rnd() - 0.5);
    fr.h = ids[0]; fr.a = ids[1]; applyCoach('h'); applyCoach('a'); renderFriendly();
  },

  /* Partida */
  'm-pause'() {
    if (!M || M.ended || (M.online && M.htWait) || !$('#subs-panel').classList.contains('hidden')) return;
    if (M.paused) {
      M.paused = false; $('#halftime').classList.add('hidden');
      clearTimeout(M.timer); M.timer = setTimeout(loopTick, 200);
    } else { M.paused = true; clearTimeout(M.timer); }
    setPauseBtn();
  },
  'm-subs'() {
    if (!M || M.ended) return;
    if (M.online && !M.htWait) { toast('No modo online, as trocas são feitas no intervalo.'); return; }
    M.wasPaused = M.paused; M.paused = true; clearTimeout(M.timer); setPauseBtn();
    M.subOut = null; renderSubs(); $('#subs-panel').classList.remove('hidden');
  },
  'm-subs-close'() { closeSubs(); },
  'm-sub-side'(el) { M.subSide = el.dataset.v; M.subOut = null; renderSubs(); },
  'm-sub-out'(el) { M.subOut = el.dataset.id; renderSubs(); },
  'm-sub-back'() { M.subOut = null; renderSubs(); },
  'm-sub-in'(el) {
    if (!M || !M.subOut) return;
    if (makeSub(M.m, M.subSide, M.subOut, el.dataset.id)) {
      if (M.online) net.mySubs.push([M.subOut, el.dataset.id]);
      M.subOut = null; flushEvents(); renderSubs(); toast('Substituição feita.');
    } else toast('Essa troca não é possível.');
  },
  'm-anim'() { animOn = !animOn; store.set('gdp_anim', animOn); setAnimBtn(); },
  'm-speed'(el) { if (!M) return; M.speed = +el.dataset.v; setSpeedBtns(); },
  'm-skip'() {
    if (!M || M.ended) return;
    clearTimeout(M.timer); hideOverlay();
    simulateAll(M.m);
    flushEvents(); updateMatchUI(); endMatchUI();
  },
  'm-tac'(el) {
    if (!M || (M.online && !M.htWait)) return;
    const s = el.dataset.side, v = el.dataset.v;
    if (M.m.sides[s].tactic === v) return;
    setTactic(M.m, s, v);
    addEv(M.m, 'info', s, `${M.m.sides[s].team.name} muda a postura para ${TACTICS[v].toLowerCase()}.`);
    flushEvents(); renderMatchTactics();
  },
  'match-continue'() {
    if (!M) return;
    const cb = M.onFinish;
    abortMatch();
    if (cb) cb();
  },

  /* Editar */
  'ed-pick'(el) { ed.id = el.dataset.id; renderEdit(); },
  'ed-new'() {
    const t = { id: 't' + Date.now().toString(36), name: 'Novo Time', short: 'NOV', c1: '#1d6fd6', c2: '#ffffff', players: genSquad(70) };
    ensureCoach(t);
    db.teams.push(t); ed.id = t.id; saveTeams(); renderEdit();
  },
  'ed-delete'() {
    if (db.teams.length <= 2) { toast('É preciso manter ao menos 2 times.'); return; }
    if (!confirm('Excluir este time?')) return;
    db.teams = db.teams.filter(t => t.id !== ed.id);
    ed.id = db.teams[0].id; saveTeams(); renderEdit();
  },
  'ed-add-player'() {
    const t = curEdit(); t.players.push({ id: uid(), name: randName(), pos: 'MID', ovr: 65 });
    saveTeams(); renderEdit();
  },
  'ed-del-player'(el) {
    const t = curEdit();
    if (t.players.length <= 11) { toast('Mantenha ao menos 11 jogadores.'); return; }
    t.players = t.players.filter(p => p.id !== el.dataset.id); saveTeams(); renderEdit();
  },
  'ed-reset'() {
    if (!confirm('Restaurar os times originais? Suas edições serão perdidas.')) return;
    db.teams = buildDefaultTeams(); ed.id = db.teams[0].id; fr.h = fr.a = null; saveTeams(); renderEdit();
  },
  'ed-export'() {
    const pack = db.teams.map(t => ({ ...t,
      players: t.players.map(p => ({ ...p, photo: embedPhoto(p.photo) })),
      coach: { ...t.coach, photo: embedPhoto(t.coach.photo) } }));
    const blob = new Blob([JSON.stringify(pack)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'manager-mode-times.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  },
  'ed-import'() { $('#file-import').click(); },
  'ed-photo'(el) { photoTarget = el.dataset.id; $('#file-photo').click(); },
  'ed-photo-clear'() { curEdit().players.forEach(p => delete p.photo); delete curEdit().coach.photo; saveTeams(); renderEdit(); toast('Fotos removidas.'); },
  'ed-photomap'() { $('#file-photomap').click(); },
  async 'ph-team'() {
    const t = curEdit();
    phStatus('Baixando fotos...');
    const r = await phDownloadTeam(t, (d, n) => phStatus(`Baixando fotos ${d}/${n}...`));
    saveTeams(); syncCareerPhotos(); renderEdit();
    toast(r.total ? `Fotos salvas no aparelho: ${r.ok}/${r.total}.` : 'Este time não tem fotos por link para baixar.');
  },
  async 'ph-all'() {
    let total = 0, ok = 0, k = 0;
    for (const t of db.teams) {
      k++;
      const r = await phDownloadTeam(t, (d, n) => phStatus(`Time ${k}/${db.teams.length} (${t.name}): fotos ${d}/${n}...`));
      total += r.total; ok += r.ok;
    }
    saveTeams(); syncCareerPhotos(); renderEdit();
    toast(total ? `Fotos salvas no aparelho: ${ok}/${total}.` : 'Nenhuma foto por link para baixar.');
  },
  'ph-export'() {
    const photos = {};
    let links = 0;
    db.teams.forEach(t => [...t.players, t.coach].forEach(x => {
      if (!x || !x.photo) return;
      const src = embedPhoto(x.photo);
      if (src && src.startsWith('data:')) photos[x.name] = src; else links++;
    }));
    const n = Object.keys(photos).length;
    if (!n) { toast('Nenhuma foto salva no aparelho. Baixe as fotos primeiro.'); return; }
    const blob = new Blob([JSON.stringify({ app: 'manager-mode', tipo: 'fotos', versao: 1, fotos: photos })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'manager-mode-fotos.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    phStatus(`${n} fotos exportadas.` + (links ? ` ${links} ainda são só links e não entraram no arquivo (baixe-as antes de exportar).` : ''));
    toast(`${n} fotos exportadas.`);
  },
  'ph-import'() { $('#file-photomap').click(); },
  'ed-photo-clear'() { curEdit().players.forEach(p => delete p.photo); delete curEdit().coach.photo; saveTeams(); renderEdit(); toast('Fotos removidas.'); },
  'ed-photomap'() { $('#file-photomap').click(); },
  async 'ph-team'() {
    const t = curEdit();
    fmStatus('Baixando fotos...');
    const r = await phDownloadTeam(t, (d, n) => fmStatus(`Baixando fotos ${d}/${n}...`));
    saveTeams(); renderEdit();
    toast(r.total ? `Fotos salvas no aparelho: ${r.ok}/${r.total}.` : 'Este time não tem fotos por link para baixar.');
  },
  async 'ph-all'() {
    let total = 0, ok = 0, k = 0;
    for (const t of db.teams) {
      k++;
      const r = await phDownloadTeam(t, (d, n) => fmStatus(`Time ${k}/${db.teams.length} (${t.name}): fotos ${d}/${n}...`));
      total += r.total; ok += r.ok;
    }
    saveTeams(); renderEdit();
    toast(total ? `Fotos salvas no aparelho: ${ok}/${total}.` : 'Nenhuma foto por link para baixar.');
  },
  'fm-update'() { fmImport('update', false); },
  'fm-new'() { fmImport('new', false); },
  'fm-update-text'() { fmImport('update', true); },
  'fm-new-text'() { fmImport('new', true); },
  'fm-paste-toggle'() { $('#fm-paste').classList.toggle('hidden'); },
  'ed-coach-photo'() { photoTarget = 'coach'; $('#file-photo').click(); },
  'ed-coach-photo-clear'() { delete curEdit().coach.photo; saveTeams(); renderEdit(); toast('Foto do treinador removida.'); },
  'cn-photo'() { photoTarget = 'cn'; $('#file-photo').click(); },

  /* Carreira */
  'cn-pick'(el) { cn.manager = ($('#cn-name') || {}).value || cn.manager; cn.teamId = el.dataset.id; if (!cn.coachPicked) cn.coachTeam = null; renderCareerNew(); },
  'cn-comp'(el) { cn.manager = ($('#cn-name') || {}).value || cn.manager; cn.comp = el.dataset.v; renderCareerNew(); },
  'cn-coach-mode'(el) { cn.manager = ($('#cn-name') || {}).value || cn.manager; cn.coachMode = el.dataset.v; renderCareerNew(); },
  'cn-pool'(el) { cn.manager = ($('#cn-name') || {}).value || cn.manager; cn.pool = el.dataset.v; renderCareerNew(); },
  'cn-size'(el) { cn.manager = ($('#cn-name') || {}).value || cn.manager; cn.size = +el.dataset.v; renderCareerNew(); },
  'cn-start'() {
    let coach, srcId = null;
    if (cn.coachMode === 'pick') {
      srcId = cn.coachTeam || cn.teamId;
      coach = clone(db.teams.find(t => t.id === srcId).coach);
    } else {
      const name = (($('#cn-name') || {}).value || cn.manager || '').trim() || 'Treinador';
      cn.manager = name;
      coach = { name, ovr: 68, form: cn.form, style: cn.style, ...(cn.photo ? { photo: cn.photo } : {}) };
    }
    const isComp = cn.comp && cn.comp !== 'liga';
    let ids;
    if (isComp) {
      ids = compParticipants(cn.comp).teams.map(t => t.id);
      if (!ids.includes(cn.teamId)) ids[0] = cn.teamId;
    } else {
      const others = poolList().filter(t => t.id !== cn.teamId).sort(() => rnd() - 0.5).slice(0, leagueSize() - 1).map(t => t.id);
      ids = [cn.teamId, ...others];
    }
    career = newCareer(cn.teamId, coach, ids, srcId, isComp ? cn.comp : null);
    careerTab = 'home';
    saveCareer(); renderCareer();
  },
  'ct-tab'(el) { careerTab = el.dataset.v; renderCareer(); },
  'c-play'() { playCareerRound(true); },
  'c-sim'() { playCareerRound(false); },
  'c-sim-end'() { let n = 0; while (career && !career.stage && !career.fired && n++ < 40) playCareerRound(false); },
  'set-form'(el) { career.formation = el.dataset.v; career.starters = null; saveCareer(); renderCareer(); },
  'sq-toggle'(el) {
    const c = career, me = CT(c, c.teamId), id = el.dataset.id;
    if (!me.players.some(p => p.id === id) || c.unavail[id]) return;
    if (!c.starters) c.starters = userLineup(c).map(p => p.id).filter(x => me.players.some(p => p.id === x));
    const set = new Set(c.starters);
    if (set.has(id)) set.delete(id);
    else {
      if (set.size >= 11) { toast('Já são 11 titulares. Toque em um Titular para tirar antes.'); return; }
      set.add(id);
    }
    c.starters = [...set];
    saveCareer(); renderCareer();
  },
  'sc-filter'(el) { scorerFilter = el.dataset.v; renderCareer(); },
  'sq-auto'() { career.starters = null; saveCareer(); renderCareer(); },
  'set-tac'(el) { career.tactic = el.dataset.v; saveCareer(); renderCareer(); },
  'se-next'() {
    const c = career;
    c.progress = progressTeams(c); c.stage = 'market'; twInit(c);
    saveCareer(); renderSeasonEnd();
  },
  'se-sign'(el) {
    const c = career, o = c.offers.find(x => x.id === el.dataset.id), t = CT(c, c.teamId);
    if (!o) return;
    const out = t.players.filter(p => p.pos === o.pos).sort((a, b) => a.ovr - b.ovr)[0];
    if (out) t.players = t.players.filter(p => p !== out);
    t.players.push({ id: o.id, name: o.name, pos: o.pos, ovr: o.ovr });
    toast(`${o.name} contratado!`);
    startNextSeason();
  },
  'tw-tab'(el) { career.tw.tab = el.dataset.v; career.tw.msg = ''; renderTransfer(); },
  'tw-day'() { twDay(career); saveCareer(); renderTransfer(); },
  'tw-day5'() { for (let i = 0; i < 5; i++) twDay(career); saveCareer(); renderTransfer(); },
  'tw-end'() {
    const c = career;
    if (!confirm('Encerrar a janela? Os negócios pendentes serão cancelados.')) return;
    c.teams.forEach(t => twFill(c, t));
    delete c.tw; startNextSeason();
  },
  'tw-search'() { const tw = career.tw; tw.search = !tw.search; if (!tw.search) tw.q = ''; renderTransfer(); const q = $('#tw-q'); if (q) q.focus(); },
  'tw-pos'(el) { career.tw.pos = el.dataset.v; career.tw.shown = 30; renderTransfer(); },
  'tw-more'() { career.tw.shown += 30; twRefreshList(); },
  'tw-open'(el) { const tw = career.tw; tw.sel = el.dataset.id; tw.msg = ''; tw.fee = null; renderTransfer(); window.scrollTo({ top: 0 }); },
  'tw-close-sel'() { career.tw.sel = null; career.tw.msg = ''; renderTransfer(); },
  'tw-bid'(el) {
    const c = career, fee = parseFloat(String(($('#tw-fee') || {}).value || '').replace(',', '.'));
    c.tw.fee = fee; c.tw.msg = twBuy(c, el.dataset.id, fee); saveCareer(); renderTransfer();
  },
  'tw-loanin'(el) { const c = career; c.tw.msg = twLoanIn(c, el.dataset.id); saveCareer(); renderTransfer(); },
  'tw-watch'(el) { const tw = career.tw, id = el.dataset.id; tw.watch = tw.watch.includes(id) ? tw.watch.filter(x => x !== id) : [...tw.watch, id]; saveCareer(); renderTransfer(); },
  'tw-my'(el) { const tw = career.tw; tw.my = el.dataset.id; tw.msg = ''; tw.loanPick = null; renderTransfer(); window.scrollTo({ top: 0 }); },
  'tw-my-close'() { const tw = career.tw; tw.my = null; tw.loanPick = null; tw.msg = ''; renderTransfer(); },
  'tw-sell'(el) {
    const c = career, f = twFind(c, el.dataset.id);
    if (!f) return;
    c.tw.listed[f.p.id] = r1(playerValue(f.p) * 1.15);
    c.tw.msg = `${f.p.name} foi colocado à venda. Avance os dias para receber propostas.`;
    saveCareer(); renderTransfer();
  },
  'tw-unlist'(el) { const c = career; delete c.tw.listed[el.dataset.id]; c.tw.msg = ''; saveCareer(); renderTransfer(); },
  'tw-loanout'(el) { career.tw.loanPick = el.dataset.id; career.tw.msg = ''; renderTransfer(); },
  'tw-loanto'(el) {
    const c = career, me = CT(c, c.teamId), f = twFind(c, el.dataset.id), to = CT(c, el.dataset.club);
    if (!f || !to) return;
    if (!twKeepsSquad(me, f.p)) { c.tw.msg = 'Emprestar deixaria seu elenco incompleto (mínimo de 18 jogadores e 2 goleiros).'; renderTransfer(); return; }
    const fee = r1(Math.max(0.1, playerValue(f.p) * 0.04));
    f.p.loan = { from: me.id, until: c.season + 1 };
    twMove(c, f.p, me, to); c.budget = r1(c.budget + fee); delete c.tw.listed[f.p.id];
    twLog(c, `Você emprestou ${f.p.name} para ${to.name}.`);
    c.tw.my = null; c.tw.loanPick = null; c.tw.msg = '';
    saveCareer(); renderTransfer(); toast(`${f.p.name} emprestado para ${to.name}.`);
  },
  'tw-accept'(el) {
    const c = career, msg = twAccept(c, el.dataset.id);
    saveCareer(); renderTransfer(); toast(msg);
  },
  'tw-reject'(el) { const c = career; c.tw.offers = c.tw.offers.filter(o => o.id !== el.dataset.id); saveCareer(); renderTransfer(); },
  'se-skip'() { startNextSeason(); },
  'c-delete'() {
    if (!confirm('Apagar a carreira salva?')) return;
    career = null; store.del('gdp_career'); renderMenu();
  }
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && A[el.dataset.act]) A[el.dataset.act](el);
});

/* Campos de formulário (Amistoso e Editar) */
document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.tw) {
    const tw = career && career.tw;
    if (!tw) return;
    if (el.dataset.tw === 'q') { tw.q = el.value; tw.shown = 30; twRefreshList(); }
    else if (el.dataset.tw === 'sort') { tw.sort = el.value; twRefreshList(); }
    return;
  }
  if (el.id === 'net-name') { net.name = el.value.slice(0, 20); return; }
  if (el.dataset.net) {
    const k = el.dataset.net;
    net.my[k] = el.value;
    if (k === 'teamId') { const t = netMyTeam(); net.my.form = t.coach.form; net.my.tac = t.coach.style; }
    net.my.ready = false; netBroadcast(); renderOnline(); return;
  }
  if (el.id === 'fm-lvl') { $('#fm-lvl-v').textContent = el.value; return; }
  if (el.dataset.fr) {
    const k = el.dataset.fr;
    fr[k] = el.type === 'checkbox' ? el.checked : el.value;
    if (k === 'h' || k === 'a') applyCoach(k);
    renderFriendly(); return;
  }
  if (el.dataset.cn) {
    const k = el.dataset.cn;
    cn[k] = el.value;
    if (k === 'coachTeam') cn.coachPicked = true;
    if (k !== 'manager') { cn.manager = ($('#cn-name') || {}).value || cn.manager; renderCareerNew(); }
    return;
  }
  if (el.dataset.coach) {
    const t = curEdit(), k = el.dataset.coach;
    t.coach[k] = k === 'ovr' ? clamp(parseInt(el.value) || 40, 40, 99) : el.value;
    saveTeams(); return;
  }
  if (el.dataset.edit) {
    const t = curEdit(); let v = el.value;
    if (el.dataset.edit === 'short') v = v.toUpperCase().slice(0, 3);
    t[el.dataset.edit] = v; saveTeams(); refreshEditMeta(); return;
  }
  if (el.dataset.pl) {
    const t = curEdit(), row = el.closest('[data-pid]');
    const p = t.players.find(x => x.id === row.dataset.pid);
    if (!p) return;
    const k = el.dataset.pl;
    if (k === 'ovr') p.ovr = clamp(parseInt(el.value) || 40, 40, 99); else p[k] = el.value;
    saveTeams(); refreshEditMeta();
  }
});

let photoTarget = null;
$('#file-photo').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !photoTarget) return;
  const img = new Image(), url = URL.createObjectURL(f);
  img.onload = () => {
    const S = 160, c = document.createElement('canvas'); c.width = c.height = S;
    const r = Math.min(img.width, img.height);
    c.getContext('2d').drawImage(img, (img.width - r) / 2, (img.height - r) * 0.2, r, r, 0, 0, S, S);
    const data = phSave(c.toDataURL('image/jpeg', 0.82));
    if (photoTarget === 'coach') { curEdit().coach.photo = data; saveTeams(); renderEdit(); toast('Foto salva.'); }
    else if (photoTarget === 'cn') { cn.photo = data; renderCareerNew(); toast('Foto salva.'); }
    else {
      const p = curEdit().players.find(x => x.id === photoTarget);
      if (p) { p.photo = data; saveTeams(); renderEdit(); toast('Foto salva.'); }
    }
    URL.revokeObjectURL(url);
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast('Não consegui abrir essa imagem.'); };
  img.src = url;
});

$('#file-photomap').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const raw = JSON.parse(r.result);
      const map = raw && raw.fotos && typeof raw.fotos === 'object' ? raw.fotos : raw && raw.photos && typeof raw.photos === 'object' ? raw.photos : raw;
      const idx = {};
      Object.keys(map).forEach(k => { if (okPhoto(map[k])) idx[normName(k)] = map[k]; });
      const saved = {};
      const resolve = key => {
        const u = idx[key];
        if (!u) return null;
        if (!u.startsWith('data:')) return u;
        return saved[key] || (saved[key] = phSave(u));
      };
      let n = 0;
      db.teams.forEach(t => [...t.players, t.coach].forEach(x => {
        if (!x) return;
        const u = resolve(normName(x.name));
        if (u) { x.photo = u; n++; }
      }));
      saveTeams(); syncCareerPhotos(); renderEdit();
      phStatus(`${n} fotos aplicadas.`);
      toast(n ? `${n} fotos aplicadas.` : 'Nenhum nome do arquivo bate com os jogadores dos seus times.');
    } catch (err) { toast('Arquivo inválido. Use um arquivo exportado pelo jogo ou {"Nome": "URL"}.'); }
  };
  r.readAsText(f);
});

$('#file-import').addEventListener('change', e => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => {
    try {
      const teams = sanitizeTeams(JSON.parse(r.result));
      if (!teams) throw new Error('inválido');
      teams.forEach(ensureCoach);
      teams.forEach(migrateTeamPhotos);
      db.teams = teams; ed.id = teams[0].id; fr.h = fr.a = null; saveTeams(); renderEdit();
      toast(`${teams.length} times importados.`);
    } catch (err) { toast('Arquivo inválido. Use um JSON exportado pelo jogo.'); }
  };
  r.readAsText(f);
  e.target.value = '';
});

/* ---------- Início ---------- */
(async () => {
  await phLoad();
  loadDB();
  career = store.get('gdp_career');
  if (career && (!career.teams || !career.fixtures)) career = null;
  if (career) career.teams.forEach(ensureCoach);
  if (PH.db) {
    let a = false, b = false;
    db.teams.forEach(t => { if (migrateTeamPhotos(t)) a = true; });
    if (career) career.teams.forEach(t => { if (migrateTeamPhotos(t)) b = true; });
    if (a) saveTeams();
    if (b) saveCareer();
  }
  i18Start();
  document.documentElement.lang = HTML_LANG[LANG];
  const lb = document.getElementById('btn-lang'); if (lb) lb.textContent = '🌐 ' + LANG.toUpperCase();
  renderMenu();
  show('menu');
  if (LANG !== 'pt') { document.title = i18Text(I18.titleOrig, null); i18Tree(document.body); }
  requestAnimationFrame(frame);
})();


/* ==========================================================
   CARREIRA JOGADOR (Manager Mode 2K27)
   Você cria o jogador; o treinador decide se ele joga.
   ========================================================== */
const PC_KEY = 'mm_pcareer', PC_GAMES = 20;
const PC_NATS = ['Brasil', 'Argentina', 'Portugal', 'Espanha', 'França', 'Inglaterra', 'Alemanha', 'Itália', 'Uruguai', 'Colômbia', 'Outra'];
const PC_POS = { GK: 'Goleiro', DEF: 'Zagueiro', MID: 'Meio-campista', ATT: 'Atacante' };
let pc = store.get(PC_KEY);
if (pc && !pc.p) pc = null;
if (pc) { const q = pc.p; if (!q.weight) q.weight = 75; if (q.ovrF == null) q.ovrF = q.ovr; if (pc.sat == null) pc.sat = 65; if (pc.cool == null) pc.cool = 0; if (pc.ovr0 == null) pc.ovr0 = q.ovrF; if (!pc.recent) pc.recent = []; }
let pcDraft = { name: '', age: 18, nat: 'Brasil', natOther: '', height: 178, weight: 74, pos: 'ATT', teamId: null };
const pcSave = () => store.set(PC_KEY, pc);
const pcClub = () => teamById(pc.teamId) || db.teams[0];

/* Momento = fase recente (últimos 5 jogos em que atuou): gols, assistências, participação em jogadas e nota. */
function pcMomentum() {
  const w = (pc.recent || []).slice(0, 5);
  if (!w.length) return { val: 50, goals: 0, assists: 0, n: 0 };
  const sum = k => w.reduce((a, x) => a + (x[k] || 0), 0), n = w.length;
  const avgRt = w.filter(x => x.rating != null).reduce((a, x) => a + x.rating, 0) / (w.filter(x => x.rating != null).length || 1);
  const val = clamp(Math.round(35 + (sum('part') / n) * 5 + sum('goals') * 6 + sum('assists') * 3 + (avgRt - 6.5) * 10), 0, 100);
  return { val, goals: sum('goals'), assists: sum('assists'), n };
}
function pcDecide(t) {
  const need = { GK: 1, DEF: 4, MID: 4, ATT: 2 }[pc.p.pos];
  const mates = t.players.filter(x => x.pos === pc.p.pos).sort((x, y) => y.ovr - x.ovr);
  const cut = (mates[need - 1] || mates[mates.length - 1] || { ovr: 60 }).ovr;
  const mo = pcMomentum(), last = (pc.recent || [])[0];
  // Fase quente reduz a distância de nível para o titular (o treinador aposta em quem está decidindo); fase ruim aumenta.
  const hot = clamp((mo.val - 50) / 50, -1, 1), gap = pc.p.ovr - cut;
  const score = (gap < 0 ? gap * (1 - 0.65 * hot) : gap) + hot * 6 + (last && last.goals ? 2 : 0) + (pc.p.trust || 0);
  const reason = !mo.n ? 'Ainda sem sequência recente: vale o seu nível atual.'
    : mo.val >= 70 ? `Grande fase: ${mo.goals} gol(s) e ${mo.assists} assistência(s) nos últimos ${mo.n} jogo(s), sempre participando das jogadas.`
    : mo.val <= 38 ? 'Fase ruim: pouca participação nas jogadas e sem gols recentes.'
    : `Fase regular: ${mo.goals} gol(s) e ${mo.assists} assistência(s) nos últimos ${mo.n} jogo(s).`;
  const pS = clamp(50 + score * 6, 4, 95), roll = rnd() * 100;
  return { res: roll < pS ? 'start' : roll < pS + (100 - pS) * 0.5 ? 'bench' : 'out', pS: Math.round(pS), cut, reason, mo: mo.val };
}

function pcMatch(res) {
  const t = pcClub(), opp = pc.pending.opp ? teamById(pc.pending.opp) : null;
  const home = pc.game % 2 === 0, me = { id: 'me', name: pc.p.name, pos: pc.p.pos, ovr: pc.p.ovr };
  let mine = t, start;
  if (res === 'start') {
    mine = { ...t, players: [...t.players, me] };
    const ids = autoLineup(t, '4-4-2').map(e => e.id);
    const weak = autoLineup(t, '4-4-2').filter(e => e.pos === me.pos).sort((x, y) => x.ovr - y.ovr)[0];
    if (weak) ids[ids.indexOf(weak.id)] = me.id;
    start = ids;
  }
  const o = home ? { hStart: start } : { aStart: start };
  return { m: createMatch(home ? mine : opp, home ? opp : mine, o), side: home ? 'h' : 'a', home };
}

function pcFinish(m, side, res) {
  const my = m.score[side], th = m.score[side === 'h' ? 'a' : 'h'];
  let goals = 0, assists = 0, played = res === 'start', min = 0;
  if (res === 'start') {
    goals = m.goals.filter(g => g.id === 'me').length;
    assists = m.goals.filter(g => g.assist === pc.p.name && g.side === side).length;
    min = 90;
  } else if (res === 'bench' && rnd() < 0.55) {
    played = true; min = ri(12, 35);
    if (rnd() < { ATT: .14, MID: .06, DEF: .025, GK: 0 }[pc.p.pos] * pc.p.ovr / 70) goals = 1;
  }
  let part = res === 'start' ? ((m.part || {}).me || 0) : (played ? goals * 3 + ri(0, 2) : 0);
  const rating = played ? Math.round(clamp(6 + goals * .9 + assists * .5 + (my > th ? .5 : my < th ? -.4 : 0) + (rnd() - .5) * 1.4, 4, 10) * 10) / 10 : null;
  const s = pc.stats;
  s.games++; if (played) { s.apps++; s.min += min; s.goals += goals; s.assists += assists; s.rs += rating; s.rn++; }
  if (res === 'start') s.starts++;
  if (rating != null) {
    pc.p.form = clamp(Math.round((rating - 6.5) * 2), -3, 3);
    pc.p.trust = clamp((pc.p.trust || 0) + (rating >= 7.2 ? 1 : rating < 6 ? -1 : 0), -5, 8);
  }
  const opp = m.sides[side === 'h' ? 'a' : 'h'].team.short;
  if (played) { pc.recent = [{ goals, assists, part, rating }].concat(pc.recent || []).slice(0, 5); }
  const q = pc.p, bmi = q.weight / ((q.height / 100) ** 2);
  let dv = rating != null ? (rating - 6.6) * 0.18 * (q.age <= 24 ? 1.3 : q.age <= 30 ? 1 : 0.6) : (res === 'out' ? -0.03 : 0);
  if (bmi < 19 || bmi > 27) dv -= 0.04;
  q.ovrF = clamp((q.ovrF ?? q.ovr) + dv, 40, 95); q.ovr = Math.round(q.ovrF);
  pc.sat = clamp(pc.sat + { start: 4, bench: played ? 1 : -2, out: -4 }[res] + (rating != null ? Math.round(rating - 6.5) : 0), 0, 100);
  pc.cool = Math.max(0, pc.cool - 1);
  pc.log.unshift({ g: pc.game + 1, res, opp, sc: `${my}x${th}`, rating, goals, assists, played, dv, part });
  pc.log = pc.log.slice(0, 8);
  pc.game++; pc.pending = null;
  pc.offers3 = null;
  if (pc.game >= PC_GAMES) { pc.stage = 'end'; const pr = pcProposals(); if (pr) { pc.offers3 = pr.list; pc.offerAvg = pr.avg; } }
  else if (pc.sat < 35 && pc.cool === 0) pc.stage = 'unhappy';
  else if (pc.game % 5 === 0) { const pr = pcProposals(); if (pr) { pc.offers3 = pr.list; pc.offerAvg = pr.avg; pc.stage = 'proposals'; } }
  pcSave();
}

function pcEndSeason(newTeam) {
  const s = pc.stats, avg = s.rn ? s.rs / s.rn : 6, p = pc.p, old = p.ovr;
  let d = p.age <= 21 ? ri(1, 4) : p.age <= 27 ? ri(0, 2) : p.age <= 31 ? ri(-1, 1) : -ri(0, 2);
  p.ovrF = clamp((p.ovrF ?? old) + d * 0.6, 40, 95); p.ovr = Math.round(p.ovrF); p.age++; p.form = 0;
  pc.hist.push({ season: pc.season, club: pcClub().short, ...s, avg: Math.round(avg * 10) / 10, ovr: p.ovr });
  if (newTeam && newTeam !== pc.teamId) { pc.teamId = newTeam; p.trust = 0; pc.sat = 65; } else pc.sat = clamp(pc.sat + 10, 0, 100);
  pc.ovr0 = p.ovrF; pc.cool = 0;
  pc.offers3 = null; pc.season++; pc.game = 0; pc.stage = 'play'; pc.stats = pcZero(); pc.pending = null; pc.log = [];
  pcSave();
}
const pcZero = () => ({ games: 0, apps: 0, starts: 0, min: 0, goals: 0, assists: 0, rs: 0, rn: 0 });

function pcRole(t) {
  const need = { GK: 1, DEF: 4, MID: 4, ATT: 2 }[pc.p.pos];
  const m = t.players.filter(x => x.pos === pc.p.pos).sort((x, y) => y.ovr - x.ovr);
  const diff = pc.p.ovr - (m[need - 1] || m[m.length - 1] || { ovr: 60 }).ovr;
  return { diff, label: diff >= 3 ? 'Titular provável' : diff >= -2 ? 'Disputa por vaga' : 'Deve ficar na reserva' };
}
function pcOffers() {
  const all = db.teams.filter(t => t.id !== pc.teamId).map(t => ({ t, ...pcRole(t) })).sort(() => rnd() - 0.5);
  const good = all.filter(o => o.diff >= -2).slice(0, 2), rest = all.filter(o => !good.includes(o)).slice(0, 4 - good.length);
  return good.concat(rest).map(o => ({ id: o.t.id, label: o.label, diff: o.diff }));
}
/* Propostas: com bom desempenho recente, 3 clubes procuram o jogador. Quanto melhor a fase, maior o clube. */
function pcProposals() {
  const w = pc.log.filter(l => l.rating != null).slice(0, 5);
  if (w.length < 3) return null;
  const avg = w.reduce((a, l) => a + l.rating, 0) / w.length;
  if (avg < 6.8) return null;
  const target = pc.p.ovr + (avg - 6.5) * 8 + 6;
  const list = db.teams.filter(t => t.id !== pc.teamId)
    .sort((x, y) => Math.abs(teamOvr(x) - target) - Math.abs(teamOvr(y) - target)).slice(0, 3)
    .map(t => ({ id: t.id, label: pcRole(t).label }));
  return list.length === 3 ? { avg: Math.round(avg * 10) / 10, list } : null;
}
const pcOfferBtns = (list, act) => list.map(o => { const c = teamById(o.id); return c ? `<button class="pc-offer" data-act="${act}" data-id="${esc(c.id)}">${badge(c)}<span><b>${esc(c.name)}</b><small>Overall ${teamOvr(c)} • ${esc(o.label)}</small></span><i>›</i></button>` : ''; }).join('');

function pcClubOptions(sel) {
  return db.teams.map(t => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)} • Overall ${teamOvr(t)}</option>`).join('');
}

function renderPC() {
  const el = $('#screen-pcareer');
  if (!pc) {
    if (!pcDraft.teamId) pcDraft.teamId = db.teams[0].id;
    el.innerHTML = `
      <div class="card"><h3>Criar jogador</h3>
        <p class="muted" style="margin-bottom:12px">Preencha os dados do seu jogador e escolha o clube onde a jornada começa. Depois, o treinador decide se você entra em campo.</p>
        <div class="pc-form">
          <label class="f">Nome<input type="text" data-pc="name" maxlength="24" value="${esc(pcDraft.name)}" placeholder="Ex.: Lucas Almeida"></label>
          <label class="f">Idade<input type="number" data-pc="age" min="15" max="40" value="${pcDraft.age}"></label>
          <label class="f">Nacionalidade<select data-pc="nat">${PC_NATS.map(n => `<option ${n === pcDraft.nat ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          ${pcDraft.nat === 'Outra' ? `<label class="f">Qual país?<input type="text" data-pc="natOther" maxlength="20" value="${esc(pcDraft.natOther)}"></label>` : ''}
          <label class="f">Altura (cm)<input type="number" data-pc="height" min="150" max="210" value="${pcDraft.height}"></label>
          <label class="f">Peso (kg)<input type="number" data-pc="weight" min="45" max="130" value="${pcDraft.weight}"></label>
          <label class="f">Posição<select data-pc="pos">${Object.entries(PC_POS).map(([k, n]) => `<option value="${k}" ${k === pcDraft.pos ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <label class="f pc-wide">Clube para começar a jornada<select data-pc="teamId">${pcClubOptions(pcDraft.teamId)}</select></label>
        </div>
        <div class="btn-row"><button class="btn primary" data-act="pc-create">Começar jornada</button><button class="btn ghost" data-act="menu">Voltar ao menu</button></div>
      </div>`;
    return;
  }
  const p = pc.p, t = pcClub(), s = pc.stats, avg = s.rn ? (s.rs / s.rn).toFixed(1) : '—';
  const coach = t.coach ? t.coach.name : 'o treinador';
  let action = '';
  if (pc.stage === 'proposals' && pc.offers3) {
    action = `<div class="card pc-call start"><h3>📩 3 clubes querem você!</h3>
      <p>Com média ${pc.offerAvg} nas últimas partidas, o seu desempenho chamou a atenção. Escolha uma proposta ou continue no ${esc(t.name)}.</p>
      <div class="pc-offers">${pcOfferBtns(pc.offers3, 'pc-take')}</div>
      <div class="btn-row"><button class="btn ghost" data-act="pc-decline">Recusar e continuar no clube</button></div></div>`;
  } else if (pc.stage === 'unhappy') {
    action = `<div class="card pc-call out"><h3>😤 Insatisfeito com a minutagem</h3>
      <p>${esc(p.name)} está sem jogar o quanto queria no ${esc(t.name)}. O que ele faz?</p>
      <div class="btn-row"><button class="btn primary" data-act="pc-leave">Pedir para sair</button><button class="btn ghost" data-act="pc-stay">Ficar e lutar por espaço</button></div>
      <p class="muted" style="margin-top:8px">Ficar: ele acredita que terá mais oportunidades, ganha confiança e treina mais forte, mas precisa mostrar serviço nos próximos jogos.</p></div>`;
  } else if (pc.stage === 'market') {
    action = `<div class="card"><h3>Propostas de outros clubes</h3><p class="muted">Veja onde você tende a ter mais minutos. Ao trocar de clube, a confiança do treinador recomeça do zero.</p>
      <div class="pc-offers">${(pc.offers || []).map(o => { const c = teamById(o.id); return c ? `<button class="pc-offer" data-act="pc-take" data-id="${esc(c.id)}">${badge(c)}<span><b>${esc(c.name)}</b><small>Overall ${teamOvr(c)} • ${esc(o.label)}</small></span><i>›</i></button>` : ''; }).join('')}</div>
      <div class="btn-row"><button class="btn ghost" data-act="pc-stay">Mudei de ideia, vou ficar</button></div></div>`;
  } else if (pc.stage === 'end') {
    action = `<div class="card pc-end"><h3>Fim da temporada ${pc.season}</h3>
      <p>${s.apps} jogos, ${s.goals} gols, ${s.assists} assistências • nota média ${avg}.</p>
      ${pc.offers3 ? `<p style="margin-top:10px"><b>📩 Propostas recebidas</b> <span class="muted">(média ${pc.offerAvg})</span></p><div class="pc-offers">${pcOfferBtns(pc.offers3, 'pc-pick-next')}</div>` : ''}
      <label class="f" style="margin-top:10px">Clube na próxima temporada<select id="pc-next-team">${pcClubOptions(pc.teamId)}</select></label>
      <div class="btn-row"><button class="btn primary" data-act="pc-season">Começar temporada ${pc.season + 1}</button></div></div>`;
  } else if (!pc.pending) {
    action = `<div class="card"><h3>Jogo ${pc.game + 1} de ${PC_GAMES}</h3>
      <p class="muted">A lista de relacionados sai quando ${esc(coach)} decidir. Seu nível, sua forma recente e a concorrência na posição pesam na escolha.</p>
      <div class="btn-row"><button class="btn primary" data-act="pc-call">Ver a convocação</button><button class="btn ghost" data-act="pc-leave">Pedir transferência</button></div></div>`;
  } else {
    const d = pc.pending, o = teamById(d.opp) || {}, txt = { start: '✅ Você é titular!', bench: '🪑 Você ficou no banco.', out: '🚫 Você não foi relacionado.' }[d.res];
    const sub = { start: `${esc(coach)} confia em você para este jogo.`, bench: 'Pode entrar no decorrer da partida.', out: `${esc(coach)} optou por outros jogadores.` }[d.res];
    action = `<div class="card pc-call ${d.res}"><h3>${txt}</h3><p>${sub}</p>
      <p>📈 ${esc(d.reason || '')}</p>
      <p class="muted">${d.home ? 'Em casa' : 'Fora'}: ${esc(t.short)} ${d.home ? 'x' : '@'} ${esc(o.name || '')} • chance de titular estimada: ${d.pS}%</p>
      <div class="btn-row">${d.res === 'start' ? '<button class="btn primary" data-act="pc-play" data-v="live">▶ Jogar ao vivo</button>' : ''}<button class="btn ${d.res === 'start' ? 'ghost' : 'primary'}" data-act="pc-play" data-v="sim">⏩ Simular partida</button></div></div>`;
  }
  const log = pc.log.length ? `<div class="card"><h3>Últimos jogos</h3><ul class="pc-log">${pc.log.map(l =>
    `<li><b>J${l.g}</b> ${esc(l.opp)} ${l.sc} <span class="muted">${{ start: 'Titular', bench: l.played ? 'Entrou' : 'Banco', out: 'Fora' }[l.res]}</span>${l.rating != null ? ` <span class="pc-rt">${l.rating.toFixed(1)}</span>` : ''}${l.dv ? ` <span class="${l.dv > 0 ? 'pc-up' : 'pc-dn'}">${l.dv > 0 ? '▲' : '▼'}${Math.abs(l.dv).toFixed(2)}</span>` : ''}${l.goals ? ` ⚽${l.goals}` : ''}${l.part ? ` <span class="muted">⚡${l.part}</span>` : ''}${l.assists ? ` 🅰️${l.assists}` : ''}</li>`).join('')}</ul></div>` : '';
  const hist = pc.hist.length ? `<div class="card"><h3>Carreira</h3><ul class="pc-log">${pc.hist.map(h => `<li><b>T${h.season}</b> ${esc(h.club)} • ${h.apps} jogos • ${h.goals} gols • nota ${h.avg} • OVR ${h.ovr}</li>`).join('')}</ul></div>` : '';
  el.innerHTML = `
    <div class="card pc-player"><div class="pc-ovr"><b>${p.ovr}</b><small>OVR</small><em class="${p.ovrF - pc.ovr0 >= 0 ? 'pc-up' : 'pc-dn'}">${p.ovrF - pc.ovr0 >= 0 ? '+' : ''}${(p.ovrF - pc.ovr0).toFixed(1)}</em></div>
      <div><h3>${esc(p.name)}</h3>
        <p class="muted">${PC_POS[p.pos]} • ${p.age} anos • ${esc(p.nat)} • ${p.height} cm • ${p.weight} kg</p>
        <p>${badge(t)} <span>${esc(t.name)}</span> <span class="muted">• Temporada ${pc.season}</span></p></div></div>
    <div class="pc-stats"><div><b>${s.apps}</b>Jogos</div><div><b>${s.starts}</b>Titular</div><div><b>${s.goals}</b>Gols</div><div><b>${s.assists}</b>Assist.</div><div><b>${avg}</b>Nota</div></div>
    <div class="pc-sat ${(() => { const v = pcMomentum().val; return v < 35 ? 'low' : v < 60 ? 'mid' : ''; })()}"><span>🔥 Momento (gols e jogadas): ${pcMomentum().val}%</span><i style="--w:${pcMomentum().val}%"></i></div>
    <div class="pc-sat ${pc.sat < 35 ? 'low' : pc.sat < 60 ? 'mid' : ''}"><span>Satisfação com a minutagem: ${pc.sat}%</span><i style="--w:${pc.sat}%"></i></div>
    ${action}${log}${hist}
    <div class="menu-sub"><button class="btn ghost" data-act="pc-delete">Apagar carreira do jogador</button></div>`;
}

Object.assign(A, {
  'go-pcareer'() { renderPC(); show('pcareer'); },
  'pc-create'() {
    const d = pcDraft, name = d.name.trim(), age = +d.age, h = +d.height;
    if (name.length < 2) return toast('Digite o nome do jogador.');
    if (!(age >= 15 && age <= 40)) return toast('A idade deve ser entre 15 e 40 anos.');
    if (!(h >= 150 && h <= 210)) return toast('A altura deve ser entre 150 e 210 cm.');
    const w = +d.weight; if (!(w >= 45 && w <= 130)) return toast('O peso deve ser entre 45 e 130 kg.');
    const nat = d.nat === 'Outra' ? (d.natOther.trim() || 'Outra') : d.nat;
    pc = { p: { name, age, nat, height: h, weight: w, pos: d.pos, ovr: 0, ovrF: 0, form: 0, trust: 0 }, sat: 65, cool: 0, ovr0: 0, recent: [],
      teamId: d.teamId, season: 1, game: 0, stage: 'play', stats: pcZero(), log: [], hist: [], pending: null };
    pc.p.ovrF = clamp(58 + ri(0, 7) + (age >= 21 && age <= 28 ? 3 : 0), 45, 80); pc.p.ovr = pc.ovr0 = pc.p.ovrF; pc.ovr0 = pc.p.ovrF;
    pcSave(); renderPC(); toast('Jogador criado. Boa sorte!');
  },
  'pc-call'() {
    const t = pcClub(), d = pcDecide(t), others = db.teams.filter(x => x.id !== t.id);
    pc.pending = { ...d, opp: pick(others).id, home: pc.game % 2 === 0 };
    pcSave(); renderPC();
  },
  'pc-play'(el) {
    const d = pc.pending; if (!d) return;
    const { m, side } = pcMatch(d.res), live = el.dataset.v === 'live' && d.res === 'start';
    const done = () => { pcFinish(m, side, d.res); renderPC(); show('pcareer'); };
    if (live) startMatchUI(m, { control: [], title: `Carreira • ${pc.p.name} • Jogo ${pc.game + 1}`, speed: 5, onFinish: done });
    else { simulateAll(m); done(); }
  },
  'pc-decline'() { pc.stage = 'play'; pc.offers3 = null; pc.sat = clamp(pc.sat + 5, 0, 100); pcSave(); renderPC(); toast('Proposta recusada. O foco segue no clube atual.'); },
  'pc-pick-next'(el) { const sel = $('#pc-next-team'); if (sel) sel.value = el.dataset.id; $$('.pc-end .pc-offer').forEach(b => b.classList.toggle('on', b === el)); toast(`${(teamById(el.dataset.id) || {}).name} escolhido para a próxima temporada.`); },
  'pc-leave'() { pc.offers = pcOffers(); pc.stage = 'market'; pcSave(); renderPC(); },
  'pc-stay'() {
    pc.stage = 'play'; pc.cool = 5; pc.sat = clamp(pc.sat + 20, 0, 100); pc.p.trust = clamp((pc.p.trust || 0) + 1, -5, 8);
    pc.p.ovrF = clamp(pc.p.ovrF + 0.3, 40, 95); pc.p.ovr = Math.round(pc.p.ovrF);
    pcSave(); renderPC(); toast('Ele decidiu ficar e lutar por espaço.');
  },
  'pc-take'(el) {
    const c = teamById(el.dataset.id); if (!c) return;
    pc.teamId = c.id; pc.p.trust = 0; pc.sat = 65; pc.cool = 3; pc.stage = pc.game >= PC_GAMES ? 'end' : 'play'; pc.offers = null; pc.offers3 = null; pc.pending = null;
    pcSave(); renderPC(); toast(`Transferência para o ${c.name} concluída.`);
  },
  'pc-season'() { const s = $('#pc-next-team'); pcEndSeason(s ? s.value : null); renderPC(); toast(`Temporada ${pc.season} começou!`); },
  'pc-delete'() { if (!confirm('Apagar a carreira do jogador?')) return; pc = null; store.del(PC_KEY); renderPC(); },
});
document.addEventListener('input', e => {
  const k = e.target.dataset && e.target.dataset.pc; if (!k) return;
  pcDraft[k] = e.target.value;
  if (k === 'nat') renderPC();
});


/* ===== Offline (PWA) ===== */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
