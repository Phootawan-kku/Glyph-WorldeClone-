/* Glyph accounts + cloud save, powered by Supabase.
   Must load BEFORE script.js.

   How it works
   - Supabase Auth handles sign-up / log-in (email + password, password reset by email).
   - The game keeps reading/writing localStorage exactly as before. This file wraps localStorage so
     the signed-in player's keys live in their own namespace (glyph_u_<userId>__...), and every
     change is pushed (debounced) to one row in the `player_saves` table.
   - On load, if the cloud copy is newer than this device's copy, it replaces the local copy.
     (Whole-save, last-write-wins.) */
(function(){
  var CFG = window.GLYPH_SUPABASE || {};
  var configured = !!(CFG.url && CFG.anonKey && !/YOUR_/.test(CFG.url + CFG.anonKey));

  var SB_KEY = 'glyph_sb_auth';              // where supabase-js keeps its session
  var NS = 'glyph_u_';
  var SYNC = 'glyph_sync_';                  // + uid : ISO time of the last cloud copy we hold
  var DIRTY = 'glyph_syncdirty_';            // + uid : '1' when local changes haven't been pushed
  var IMPORT_PENDING = 'glyph_import_pending';
  var IMPORTED = 'glyph_guest_imported_v1';
  // device-wide keys that are never namespaced
  var GLOBAL = /^(glyph_sb_auth|glyph_import_pending|glyph_guest_imported_v1|glyph_seen_howto|glyph_theme_v1|glyph_sound_v1|glyph_sync_.*|glyph_syncdirty_.*)$/;

  var ls = window.localStorage;
  var rawGet = Storage.prototype.getItem, rawSet = Storage.prototype.setItem, rawDel = Storage.prototype.removeItem;
  function g(k){ try{ return rawGet.call(ls, k); }catch(e){ return null; } }
  function s(k,v){ try{ rawSet.call(ls, k, v); }catch(e){} }
  function d(k){ try{ rawDel.call(ls, k); }catch(e){} }
  function allKeys(){ var o = []; try{ for (var i=0;i<ls.length;i++) o.push(ls.key(i)); }catch(e){} return o; }

  // ---- who is signed in? (read synchronously so the game boots with the right save) ----
  function storedUser(){
    try{ var v = JSON.parse(g(SB_KEY)); return (v && v.user && v.user.id) ? v.user : null; }catch(e){ return null; }
  }
  var user = configured ? storedUser() : null;
  var prefix = user ? NS + user.id + '__' : '';
  var recovering = /type=recovery/.test(location.hash);

  function mapKey(k){ return (prefix && /^glyph_/.test(k) && !GLOBAL.test(k)) ? prefix + k : k; }
  var pushTimer = null;
  function touched(k){
    if (prefix && /^glyph_/.test(k) && !GLOBAL.test(k)){ s(DIRTY + user.id, '1'); schedulePush(); }
  }
  Storage.prototype.getItem = function(k){ return this === ls ? rawGet.call(this, mapKey(k)) : rawGet.call(this, k); };
  Storage.prototype.setItem = function(k, v){ var r = (this === ls) ? rawSet.call(this, mapKey(k), v) : rawSet.call(this, k, v); if (this === ls) touched(k); return r; };
  Storage.prototype.removeItem = function(k){ var r = (this === ls) ? rawDel.call(this, mapKey(k)) : rawDel.call(this, k); if (this === ls) touched(k); return r; };

  function nsKeys(){ return prefix ? allKeys().filter(function(k){ return k.indexOf(prefix) === 0; }) : []; }
  function guestKeys(){ return allKeys().filter(function(k){ return /^glyph_/.test(k) && !GLOBAL.test(k) && k.indexOf(NS) !== 0; }); }
  function hasGuestData(){ return !g(IMPORTED) && guestKeys().length > 0; }

  // ---- Supabase client ----
  var libOk = !!(window.supabase && window.supabase.createClient);
  var client = null;
  if (configured && libOk){
    try{
      client = window.supabase.createClient(CFG.url, CFG.anonKey, {
        auth: { storageKey: SB_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
    }catch(e){ client = null; }
  }

  // ---- cloud sync ----
  var status = 'idle';   // idle | syncing | synced | offline
  var lastSyncedAt = null;
  function setStatus(st){
    status = st; if (st === 'synced') lastSyncedAt = Date.now();
    var el = document.getElementById('acct-sync'); if (el) el.textContent = statusText();
  }
  function statusText(){
    if (status === 'syncing') return 'Syncing…';
    if (status === 'offline') return 'Offline — changes will sync when you\'re back online';
    if (status === 'synced') return 'Saved to the cloud ✓';
    return user ? 'Cloud save on' : '';
  }
  function collect(){
    var data = {}; nsKeys().forEach(function(k){ data[k.slice(prefix.length)] = g(k); }); return data;
  }
  function push(){
    if (!client || !user) return Promise.resolve();
    clearTimeout(pushTimer); pushTimer = null;
    setStatus('syncing');
    return client.from('player_saves')
      .upsert({ user_id: user.id, data: collect(), updated_at: new Date().toISOString() })
      .select('updated_at').single()
      .then(function(r){
        if (r.error) throw r.error;
        s(SYNC + user.id, r.data.updated_at); d(DIRTY + user.id); setStatus('synced');
      })
      .catch(function(){ s(DIRTY + user.id, '1'); setStatus('offline'); });
  }
  function schedulePush(){
    if (!client || !user) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, 1500);
  }
  document.addEventListener('visibilitychange', function(){ if (document.hidden && pushTimer) push(); });
  window.addEventListener('pagehide', function(){ if (pushTimer) push(); });
  window.addEventListener('online', function(){ if (user && g(DIRTY + user.id)) push(); });

  // runs once per page load for a signed-in player
  function bootstrap(){
    if (!client || !user || recovering) return;
    setStatus('syncing');
    client.from('player_saves').select('data, updated_at').eq('user_id', user.id).maybeSingle()
      .then(function(r){
        if (r.error) throw r.error;
        var row = r.data, last = g(SYNC + user.id), dirty = !!g(DIRTY + user.id);
        if (row){
          var cloudNewer = !last || Date.parse(row.updated_at) > Date.parse(last);
          if (cloudNewer){
            // another device (or a fresh install) has the latest save: adopt it
            var before = JSON.stringify(collect());
            nsKeys().forEach(d);
            Object.keys(row.data || {}).forEach(function(k){ if (typeof row.data[k] === 'string') s(prefix + k, row.data[k]); });
            s(SYNC + user.id, row.updated_at); d(DIRTY + user.id);
            if (JSON.stringify(collect()) !== before){ location.reload(); return; }
            setStatus('synced');
          } else if (dirty){ return push(); }
          else setStatus('synced');
        } else {
          // first time this account has a cloud save
          var imported = false;
          if (g(IMPORT_PENDING)){
            d(IMPORT_PENDING);
            if (hasGuestData()){
              guestKeys().forEach(function(k){ var v = g(k); if (v !== null) s(prefix + k, v); });
              s(IMPORTED, '1'); imported = true;
            }
          }
          if (nsKeys().length){
            return push().then(function(){ if (imported) location.reload(); });
          }
          setStatus('synced');
        }
      })
      .catch(function(){ setStatus('offline'); });
  }

  // ---- auth actions ----
  function errMsg(e){
    var m = (e && e.message) || 'Something went wrong';
    if (/invalid login/i.test(m)) return 'Wrong email or password';
    if (/already registered|already been registered/i.test(m)) return 'That email already has an account — try logging in';
    if (/email not confirmed/i.test(m)) return 'Please confirm your email first (check your inbox)';
    if (/rate limit/i.test(m)) return 'Too many attempts — wait a minute and try again';
    if (/fetch|network/i.test(m)) return 'Can\'t reach the server — check your connection';
    return m;
  }
  function need(){ return client ? null : new Error(!configured ? 'Supabase isn\'t set up yet' : 'Couldn\'t load the account service (are you offline?)'); }
  var acting = false;
  var A = {
    user: function(){ return user; },
    signUp: function(email, pw, username, importGuest){
      var e = need(); if (e) return Promise.reject(e);
      acting = true;
      if (importGuest && hasGuestData()) s(IMPORT_PENDING, '1'); else d(IMPORT_PENDING);
      return client.auth.signUp({
        email: email,
        password: pw,
        options: {
          data: { username: username },
          emailRedirectTo: location.origin + location.pathname
        }
      })
        .then(function(r){ if (r.error) throw r.error; return { needsConfirm: !r.data.session }; });
    },
    signIn: function(email, pw){
      var e = need(); if (e) return Promise.reject(e);
      acting = true;
      return client.auth.signInWithPassword({ email: email, password: pw }).then(function(r){ if (r.error) throw r.error; });
    },
    signOut: function(){
      if (!client) return Promise.resolve();
      acting = true;
      var p = pushTimer ? push() : Promise.resolve();
      return p.then(function(){ return client.auth.signOut(); });
    },
    isCoinGrantAdmin: function(){
      if (!client || !user) return Promise.resolve(false);
      return client.rpc('is_coin_grant_admin').then(function(r){
        if (r.error) throw r.error;
        return r.data === true;
      });
    },
    grantCoins: function(amount){
      var e = need(); if (e) return Promise.reject(e);
      if (!user) return Promise.reject(new Error('Log in to continue'));
      var sync = (pushTimer || g(DIRTY + user.id)) ? push() : Promise.resolve();
      return sync.then(function(){
        if (g(DIRTY + user.id)) throw new Error('Your save could not sync. Reconnect and try again.');
        return client.rpc('grant_owner_coins', { p_amount: amount });
      }).then(function(r){
        if (r.error) throw r.error;
        return Number(r.data);
      });
    },
    reset: function(email){
      var e = need(); if (e) return Promise.reject(e);
      return client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname })
        .then(function(r){ if (r.error) throw r.error; });
    },
    newPassword: function(pw){
      var e = need(); if (e) return Promise.reject(e);
      return client.auth.updateUser({ password: pw }).then(function(r){ if (r.error) throw r.error; });
    },
    deleteAccount: function(){
      var e = need(); if (e) return Promise.reject(e);
      var uid = user.id;
      return client.rpc('delete_my_account').then(function(r){
        if (r.error) throw r.error;
        allKeys().filter(function(k){ return k.indexOf(NS + uid + '__') === 0; }).forEach(d);
        d(SYNC + uid); d(DIRTY + uid);
        return client.auth.signOut();
      });
    },
    syncNow: push
  };
  window.GlyphAuth = A;

  if (client){
    client.auth.onAuthStateChange(function(evt, session){
      if (evt === 'PASSWORD_RECOVERY'){ recovering = true; open('recovery'); return; }
      if (acting || recovering) return;
      var uid = session && session.user ? session.user.id : null;
      if ((evt === 'SIGNED_IN' && uid && !user) || (evt === 'SIGNED_OUT' && user)) location.reload();
    });
  }

  // ---------- UI ----------
  var $ = function(id){ return document.getElementById(id); };
  var overlay = $('acct-overlay'), body = $('acct-body'), btn = $('acct-btn');
  if (!overlay || !body || !btn){ bootstrap(); return; }
  function esc(t){ return String(t == null ? '' : t).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
  function displayName(u){ return (u.user_metadata && u.user_metadata.username) || (u.email ? u.email.split('@')[0] : 'Player'); }

  function refreshBtn(){
    btn.classList.toggle('signed-in', !!user);
    btn.title = user ? 'Signed in as ' + displayName(user) : 'Log in or create account';
    btn.setAttribute('aria-label', btn.title);
    $('acct-btn-label').textContent = user ? displayName(user).charAt(0).toUpperCase() : '';
  }
  function open(view){ render(view); overlay.classList.add('open'); }
  function close(){ overlay.classList.remove('open'); }

  var tab = 'login';
  function notice(){
    if (!configured) return '<div class="acct-banner">Cloud accounts aren\'t connected yet. Add your Supabase URL and publishable key to <b>config.js</b> (see SUPABASE_SETUP.md).</div>';
    if (!libOk) return '<div class="acct-banner">Couldn\'t load the account service. Check your connection and reload.</div>';
    return '';
  }
  function render(view){
    if (view === 'recovery') return renderRecovery();
    if (user) return renderProfile();
    tab = view || tab;
    if (tab === 'forgot') return renderForgot();
    var create = tab === 'create';
    var canImport = create && hasGuestData();
    body.innerHTML =
      '<h2>' + (create ? 'Create account' : 'Welcome back') + '</h2>' +
      '<p class="sub">' + (create ? 'Sync your coins, themes and stats on every device.' : 'Log in to load your progress.') + '</p>' + notice() +
      '<div class="acct-tabs" role="tablist"><button type="button" data-tab="login" class="' + (!create ? 'active' : '') + '">Log in</button>' +
      '<button type="button" data-tab="create" class="' + (create ? 'active' : '') + '">Create account</button></div>' +
      '<form id="acct-form" autocomplete="on" novalidate>' +
        '<label class="acct-field"><span>Email</span><input id="acct-email" name="email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" required></label>' +
        (create ? '<label class="acct-field"><span>Username (shown in game)</span><input id="acct-user" name="username" maxlength="16" autocomplete="nickname" autocapitalize="none" spellcheck="false" required></label>' : '') +
        '<label class="acct-field"><span>Password</span><input id="acct-pass" name="password" type="password" autocomplete="' + (create ? 'new-password' : 'current-password') + '" required></label>' +
        (create ? '<label class="acct-field"><span>Confirm password</span><input id="acct-pass2" type="password" autocomplete="new-password" required></label>' : '') +
        (canImport ? '<label class="acct-check"><input type="checkbox" id="acct-import" checked><span>Bring my current guest progress (coins, stats, themes) into this account</span></label>' : '') +
        '<div class="acct-error" id="acct-error" role="alert"></div>' +
        '<button type="submit" class="share-btn" id="acct-submit">' + (create ? 'CREATE ACCOUNT' : 'LOG IN') + '</button>' +
      '</form>' +
      (!create ? '<button type="button" class="acct-link" data-tab="forgot">Forgot password?</button>' : '');
    var f = $('acct-email'); if (f) setTimeout(function(){ f.focus(); }, 60);
  }
  function renderForgot(){
    body.innerHTML =
      '<h2>Reset password</h2><p class="sub">We\'ll email you a link to choose a new one.</p>' + notice() +
      '<form id="acct-form"><label class="acct-field"><span>Email</span><input id="acct-email" type="email" autocomplete="email" required></label>' +
      '<div class="acct-error" id="acct-error" role="alert"></div>' +
      '<button type="submit" class="share-btn" id="acct-submit">SEND RESET LINK</button></form>' +
      '<button type="button" class="acct-link" data-tab="login">← Back to log in</button>';
  }
  function renderRecovery(){
    body.innerHTML =
      '<h2>Choose a new password</h2><p class="sub">You\'re almost done.</p>' +
      '<form id="acct-form"><label class="acct-field"><span>New password</span><input id="acct-pass" type="password" autocomplete="new-password" required></label>' +
      '<label class="acct-field"><span>Confirm password</span><input id="acct-pass2" type="password" autocomplete="new-password" required></label>' +
      '<div class="acct-error" id="acct-error" role="alert"></div>' +
      '<button type="submit" class="share-btn" id="acct-submit">SAVE PASSWORD</button></form>';
    tab = 'recovery';
  }
  function renderProfile(){
    function read(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } }
    var coins = read('glyph_coins_v1') || {}, ds = read('glyph_stats_v1') || {}, cs = read('glyph_casual_stats_v1') || {};
    var played = (ds.played||0) + (cs.played||0), wins = (ds.wins||0) + (cs.wins||0);
    var name = displayName(user);
    body.innerHTML =
      '<div class="acct-avatar">' + esc(name.charAt(0).toUpperCase()) + '</div>' +
      '<h2>' + esc(name) + '</h2><p class="sub">' + esc(user.email || '') + '</p>' +
      '<div class="stats-row">' +
        '<div class="stat"><div class="n">' + (coins.coins||0).toLocaleString() + '</div><div class="l">COINS</div></div>' +
        '<div class="stat"><div class="n">' + played + '</div><div class="l">PLAYED</div></div>' +
        '<div class="stat"><div class="n">' + wins + '</div><div class="l">WINS</div></div>' +
        '<div class="stat"><div class="n">' + (ds.maxStreak||0) + '</div><div class="l">BEST DAILY STREAK</div></div>' +
      '</div>' +
      '<div class="acct-sync" id="acct-sync">' + esc(statusText()) + '</div>' +
      '<button type="button" class="share-btn ghost" id="acct-syncnow">SYNC NOW</button>' +
      '<div class="acct-forgot" id="acct-owner-grant" style="display:none;">' +
        '<p><b>Owner coin grant</b></p>' +
        '<label class="acct-field"><span>Coins to add (1–1,000,000)</span><input id="acct-grant-amount" type="number" min="1" max="1000000" step="1" inputmode="numeric"></label>' +
        '<div class="acct-error" id="acct-grant-error" role="alert"></div>' +
        '<button type="button" class="share-btn ghost" id="acct-grant-go">ADD COINS</button></div>' +
      '<button type="button" class="share-btn" id="acct-logout">LOG OUT</button>' +
      '<button type="button" class="acct-link danger" id="acct-delete-toggle">Delete this account…</button>' +
      '<div class="acct-forgot" id="acct-delete-box" style="display:none;">' +
        '<p>This permanently deletes your account and cloud save. Type <b>DELETE</b> to confirm.</p>' +
        '<label class="acct-field"><input id="acct-del-confirm" autocomplete="off"></label>' +
        '<div class="acct-error" id="acct-error" role="alert"></div>' +
        '<button type="button" class="share-btn danger" id="acct-delete-go">DELETE ACCOUNT</button></div>';
    A.isCoinGrantAdmin().then(function(isAdmin){
      var controls = $('acct-owner-grant');
      if (isAdmin && controls) controls.style.display = 'block';
    }).catch(function(){});
  }
  function err(msg, ok){ var e = $('acct-error'); if (e){ e.textContent = msg || ''; e.classList.toggle('ok', !!ok); } }
  function busy(on){ var b = $('acct-submit') || $('acct-delete-go'); if (b){ b.disabled = on; b.style.opacity = on ? .6 : 1; } }
  function fail(x){ acting = false; busy(false); err(errMsg(x)); }

  body.addEventListener('click', function(e){
    var t = e.target.closest ? e.target.closest('button') : null;
    if (!t) return;
    if (t.dataset.tab){ render(t.dataset.tab); return; }
    if (t.id === 'acct-logout'){ A.signOut().then(function(){ location.reload(); }).catch(function(){ location.reload(); }); }
    else if (t.id === 'acct-syncnow'){ push(); }
    else if (t.id === 'acct-grant-go'){
      var amount = Number($('acct-grant-amount').value);
      var feedback = $('acct-grant-error');
      if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000){
        feedback.textContent = 'Enter a whole number from 1 to 1,000,000';
        return;
      }
      feedback.textContent = '';
      t.disabled = true;
      A.grantCoins(amount).then(function(balance){
        feedback.textContent = 'Added ' + amount.toLocaleString() + ' coins. New balance: ' + balance.toLocaleString() + '.';
        setTimeout(function(){ location.reload(); }, 700);
      }).catch(function(error){
        feedback.textContent = errMsg(error);
        t.disabled = false;
      });
    }
    else if (t.id === 'acct-delete-toggle'){ var b = $('acct-delete-box'); b.style.display = b.style.display === 'none' ? 'block' : 'none'; }
    else if (t.id === 'acct-delete-go'){
      if ($('acct-del-confirm').value.trim() !== 'DELETE'){ err('Type DELETE to confirm'); return; }
      err(''); busy(true); acting = true;
      A.deleteAccount().then(function(){ location.reload(); }).catch(fail);
    }
  });
  body.addEventListener('submit', function(e){
    if (e.target.id !== 'acct-form') return;
    e.preventDefault(); err('');
    var email = ($('acct-email') && $('acct-email').value || '').trim();
    var pass = $('acct-pass') && $('acct-pass').value;
    if (tab === 'forgot'){
      if (!email){ err('Enter your email'); return; }
      busy(true);
      A.reset(email).then(function(){ busy(false); err('If that email has an account, a reset link is on its way.', true); }).catch(fail);
      return;
    }
    if (tab === 'recovery'){
      if (!pass || pass.length < 6){ err('Password must be at least 6 characters'); return; }
      if (pass !== $('acct-pass2').value){ err('Passwords don\'t match'); return; }
      busy(true); acting = true;
      A.newPassword(pass).then(function(){ location.hash = ''; location.reload(); }).catch(fail);
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(email)){ err('Enter a valid email'); return; }
    if (!pass){ err('Enter your password'); return; }
    if (tab === 'create'){
      var uname = $('acct-user').value.trim();
      if (!/^[A-Za-z0-9_]{3,16}$/.test(uname)){ err('Username: 3–16 letters, numbers or _'); return; }
      if (pass.length < 6){ err('Password must be at least 6 characters'); return; }
      if (pass !== $('acct-pass2').value){ err('Passwords don\'t match'); return; }
      busy(true);
      var imp = $('acct-import');
      A.signUp(email, pass, uname, imp && imp.checked).then(function(r){
        if (r.needsConfirm){
          acting = false; busy(false);
          body.innerHTML = '<h2>Check your email</h2><p class="sub">We sent a confirmation link to <b>' + esc(email) + '</b>. Open it, then come back and log in.</p>' +
            '<button type="button" class="share-btn" data-tab="login">GO TO LOG IN</button>';
        } else location.reload();
      }).catch(fail);
    } else {
      busy(true);
      A.signIn(email, pass).then(function(){ location.reload(); }).catch(fail);
    }
  });
  btn.addEventListener('click', function(){ open(); });
  $('acct-close').addEventListener('click', close);
  overlay.addEventListener('click', function(e){ if (e.target === overlay) close(); });

  refreshBtn();
  bootstrap();
  if (recovering && client) setTimeout(function(){ open('recovery'); }, 400);
})();
