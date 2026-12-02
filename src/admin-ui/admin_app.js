/* SathiCare Admin - all 20 sections: login, dashboard, partners, bookings, assignment, patients, payments, wallet, emergency,
   live tracking, hospitals, services, documents, membership, service areas, notifications, reviews, reports, support, admins, settings */
(function () {
  'use strict';

  // ------------------------------------------------------------------ helpers
  var $ = function (id) { return document.getElementById(id); };
  var view = $('view');

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dt(v) {
    if (!v) return '-';
    var d = new Date(v);
    if (isNaN(d)) return '-';
    return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function day(v) {
    var d = new Date(v);
    return isNaN(d) ? '-' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function rs(n) { return 'Rs ' + Number(n || 0).toLocaleString('en-IN'); }

  var toastTimer = null;
  function toast(msg, isErr) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast hidden'; }, 3500);
  }

  var STATUS = {
    pendingVerification: ['Pending Verification', 'orange'],
    confirmed: ['Confirmed', 'blue'],
    attendantAssigned: ['Partner Assigned', 'teal'],
    enRoute: ['Partner On The Way', 'teal'],
    pickedUp: ['Patient Picked Up', 'teal'],
    atHospital: ['At Hospital', 'teal'],
    completed: ['Completed', 'green'],
    rated: ['Completed (Rated)', 'green'],
    cancelled: ['Cancelled', 'red'],
    noShow: ['No Show', 'red']
  };
  function statusPill(s) {
    var x = STATUS[s] || [s, ''];
    return '<span class="pill ' + x[1] + '">' + esc(x[0]) + '</span>';
  }
  var PAY = { pending: ['Not paid', 'orange'], advance_paid: ['Advance paid', 'blue'], paid: ['Fully paid', 'green'], refunded: ['Refunded', 'red'] };
  function payPill(s) {
    var x = PAY[s] || [s, ''];
    return '<span class="pill ' + x[1] + '">' + esc(x[0]) + '</span>';
  }
  function verifiedPill(p) {
    return p.verified ? '<span class="pill green">Verified</span>' : '<span class="pill orange">Pending approval</span>';
  }
  var PSTATUS = { available: ['Online', 'green'], on_trip: ['On a visit', 'teal'], offline: ['Offline', ''] };
  function partnerStatusPill(s) {
    var x = PSTATUS[s] || [s, ''];
    return '<span class="pill ' + x[1] + '">' + esc(x[0]) + '</span>';
  }

  // ------------------------------------------------------------------ session + API
  var session = null;
  try { session = JSON.parse(sessionStorage.getItem('sc_admin') || 'null'); } catch (e) { session = null; }
  function saveSession() {
    try { sessionStorage.setItem('sc_admin', JSON.stringify(session)); } catch (e) { /* ignore */ }
  }
  function clearSession() {
    session = null;
    try { sessionStorage.removeItem('sc_admin'); } catch (e) { /* ignore */ }
  }

  async function rawFetch(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (session && session.accessToken && !opts.noAuth) headers.Authorization = 'Bearer ' + session.accessToken;
    var res = await fetch(path, { method: opts.method || 'GET', headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    return { ok: res.ok, status: res.status, data: data };
  }

  async function api(path, opts) {
    var r = await rawFetch(path, opts);
    if (r.status === 401 && session && session.refreshToken && !(opts && opts.noAuth)) {
      var rr = await rawFetch('/api/auth/refresh', { method: 'POST', body: { refreshToken: session.refreshToken }, noAuth: true });
      if (rr.ok) {
        session.accessToken = rr.data.accessToken;
        session.refreshToken = rr.data.refreshToken;
        saveSession();
        r = await rawFetch(path, opts);
      } else {
        clearSession();
        showLogin('Your session ended. Please login again.');
        throw new Error('Session ended');
      }
    }
    if (!r.ok) {
      var m = (r.data && r.data.error && r.data.error.message) || ('Request failed (' + r.status + ')');
      throw new Error(m);
    }
    return r.data;
  }

  // ------------------------------------------------------------------ login
  function showLogin(msg) {
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
    $('loginMsg').textContent = msg || '';
  }
  // My admin role, from the server. The server checks every request too; this only decides which sections to show.
  var me = { role: 'support', label: '', can: [] };
  function can(perm) { return me.can.indexOf('*') >= 0 || me.can.indexOf(perm) >= 0; }
  var PAGE_NEEDS = {
    dashboard: 'view.ops', patients: 'view.ops', family: 'view.ops', partners: 'view.ops', partner: 'view.ops', hospitals: 'view.ops', services: 'view.ops',
    bookings: 'view.ops', booking: 'view.ops', assign: 'ops.bookings', live: 'view.ops', documents: 'view.documents', payments: 'view.money',
    wallet: 'view.money', membership: 'view.money', emergency: 'view.ops', notifications: 'view.ops', reviews: 'view.ops', areas: 'view.ops',
    reports: 'view.money', support: 'view.ops', roles: 'owner', settings: 'owner'
  };
  function pageAllowed(page) { var need = PAGE_NEEDS[page]; return !need || can(need); }
  async function showApp() {
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('who').textContent = session.user.name + ' (' + session.user.phone + ')';
    try {
      me = await api('/api/admin/me');
      $('who').textContent = session.user.name + ' - ' + me.label;
    } catch (e) { me = { role: 'support', label: '', can: [] }; }
    buildNav();
    route();
  }
  function phoneValue() {
    var p = $('phone').value.replace(/\D/g, '');
    return p.length === 10 ? '+91' + p : null;
  }
  $('sendOtp').addEventListener('click', async function () {
    var phone = phoneValue();
    if (!phone) { $('loginMsg').textContent = 'Enter a 10 digit mobile number.'; return; }
    try {
      await api('/api/auth/send-otp', { method: 'POST', body: { phone: phone }, noAuth: true });
      $('loginMsg').textContent = 'OTP sent. Enter it below.';
      $('otp').focus();
    } catch (e) { $('loginMsg').textContent = e.message; }
  });
  $('loginForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var phone = phoneValue();
    var code = $('otp').value.trim();
    if (!phone) { $('loginMsg').textContent = 'Enter a 10 digit mobile number.'; return; }
    if (code.length !== 6) { $('loginMsg').textContent = 'Enter the 6 digit OTP.'; return; }
    try {
      var d = await api('/api/auth/verify-otp', { method: 'POST', body: { phone: phone, code: code }, noAuth: true });
      if (!d.user || d.user.role !== 'admin') {
        $('loginMsg').textContent = 'This number is not an admin account.';
        return;
      }
      session = { accessToken: d.accessToken, refreshToken: d.refreshToken, user: d.user };
      saveSession();
      $('otp').value = '';
      showApp();
    } catch (e) { $('loginMsg').textContent = e.message; }
  });
  $('logoutBtn').addEventListener('click', async function () {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    clearSession();
    showLogin('');
  });
  $('refreshBtn').addEventListener('click', function () { route(); });
  $('menuBtn').addEventListener('click', function () { $('app').classList.toggle('menu-open'); });

  // ------------------------------------------------------------------ navigation
  var NAV = [
    ['dashboard', 'Dashboard', 1], ['patients', 'Patient Management', 1], ['partners', 'Partner Management', 1],
    ['hospitals', 'Hospital Management', 1], ['services', 'Service Management', 1], ['bookings', 'Booking Management', 1],
    ['assign', 'Partner Assignment', 1], ['live', 'Live Visit Tracking', 1], ['documents', 'Document Management', 1],
    ['payments', 'Payment Management', 1], ['wallet', 'Wallet Management', 1], ['membership', 'Membership Management', 1],
    ['emergency', 'Emergency Management', 1], ['notifications', 'Notification Management', 1], ['reviews', 'Reviews & Ratings', 1],
    ['areas', 'Service Areas', 1], ['reports', 'Reports & Analytics', 1], ['support', 'Support Management', 1],
    ['roles', 'Admin Roles & Permissions', 1], ['settings', 'Settings', 1]
  ];
  function buildNav() {
    $('nav').innerHTML = NAV.map(function (n, i) {
      if (!pageAllowed(n[0])) return '';
      var no = (i + 1 < 10 ? '0' : '') + (i + 1);
      return '<a class="nav-item" data-page="' + n[0] + '" href="#' + n[0] + '"><span class="no">' + no + '</span>' + esc(n[1]) +
        (n[2] > 1 ? '<span class="soon">Part ' + n[2] + '</span>' : '') + '</a>';
    }).join('');
  }
  function setActive(page, title) {
    $('pageTitle').textContent = title;
    var items = document.querySelectorAll('.nav-item');
    for (var i = 0; i < items.length; i++) items[i].classList.toggle('active', items[i].getAttribute('data-page') === page);
    $('app').classList.remove('menu-open');
  }
  function loading() { view.innerHTML = '<div class="empty">Loading...</div>'; }
  function failed(e) { view.innerHTML = '<div class="empty">Could not load: ' + esc(e.message) + '</div>'; }

  var routeToken = 0, liveTimer = null;
  async function route() {
    if (!session) return;
    var h = (location.hash || '#dashboard').slice(1);
    var parts = h.split('/');
    var page = parts[0], id = parts[1];
    var my = ++routeToken;
    clearTimeout(liveTimer);
    if (!(page === 'live' && view.querySelector('.live-grid'))) loading();
    try {
      var html;
      if (!pageAllowed(page)) {
        $('pageTitle').textContent = 'Not available';
        html = '<div class="panel"><h2>This section is not part of your role</h2><p class="muted">You are logged in as <strong>' + esc(me.label) + '</strong>. Ask an Owner admin if you need this section.</p></div>';
      }
      else if (page === 'dashboard') { setActive('dashboard', 'Dashboard'); html = await dashboardPage(); }
      else if (page === 'partners') { setActive('partners', 'Partner Management'); html = await partnersPage(); }
      else if (page === 'partner' && id) { setActive('partners', 'Partner Details'); html = await partnerPage(id); }
      else if (page === 'bookings') { setActive('bookings', 'Booking Management'); html = await bookingsPage(); }
      else if (page === 'booking' && id) { setActive('bookings', 'Booking Details'); html = await bookingPage(id); }
      else if (page === 'assign') { setActive('assign', 'Partner Assignment'); html = await assignPage(); }
      else if (page === 'patients') { setActive('patients', 'Patient Management'); html = await familiesPage(); }
      else if (page === 'family' && id) { setActive('patients', 'Patient Account'); html = await familyPage(id); }
      else if (page === 'payments') { setActive('payments', 'Payment Management'); html = await paymentsPage(); }
      else if (page === 'wallet') { setActive('wallet', 'Wallet Management'); html = await walletPage(); }
      else if (page === 'emergency') { setActive('emergency', 'Emergency Management'); html = await emergencyPage(); }
      else if (page === 'live') { setActive('live', 'Live Visit Tracking'); html = await livePage(); }
      else if (page === 'hospitals') { setActive('hospitals', 'Hospital Management'); html = await hospitalsPage(); }
      else if (page === 'services') { setActive('services', 'Service Management'); html = await servicesPage(); }
      else if (page === 'documents') { setActive('documents', 'Document Management'); html = await documentsPage(); }
      else if (page === 'membership') { setActive('membership', 'Membership Management'); html = await membershipPage(); }
      else if (page === 'areas') { setActive('areas', 'Service Areas'); html = await areasPage(); }
      else if (page === 'notifications') { setActive('notifications', 'Notification Management'); html = await notificationsPage(); }
      else if (page === 'reviews') { setActive('reviews', 'Reviews & Ratings'); html = await reviewsPage(); }
      else if (page === 'reports') { setActive('reports', 'Reports & Analytics'); html = await reportsPage(); }
      else if (page === 'support') { setActive('support', 'Support Management'); html = await supportPage(); }
      else if (page === 'roles') { setActive('roles', 'Admin Roles & Permissions'); html = await rolesPage(); }
      else if (page === 'settings') { setActive('settings', 'Settings'); html = await settingsPage(); }
      else { html = soonPage(page); }
      if (my === routeToken) {
        view.innerHTML = html;
        if (page === 'live') liveTimer = setTimeout(function () { if ((location.hash || '').slice(1) === 'live') route(); }, 20000);
      }
    } catch (e) {
      if (my === routeToken && session) failed(e);
    }
  }
  window.addEventListener('hashchange', route);

  function soonPage(page) {
    var n = null;
    for (var i = 0; i < NAV.length; i++) if (NAV[i][0] === page) n = NAV[i];
    if (!n) { setActive('', 'Not found'); return '<div class="empty">Page not found.</div>'; }
    setActive(n[0], n[1]);
    return '<div class="panel"><h2>' + esc(n[1]) + '</h2><p class="muted">This section is planned for Part ' + n[2] +
      ' of the admin panel and is not built yet. The sections without a Part label in the menu are ready to use.</p></div>';
  }

  // ------------------------------------------------------------------ dashboard
  function card(label, value, color, href) {
    var inner = '<div class="k">' + esc(label) + '</div><div class="v">' + esc(value) + '</div>';
    return href ? '<a class="card ' + color + '" href="' + href + '">' + inner + '</a>' : '<div class="card ' + color + '">' + inner + '</div>';
  }
  function barChart(rows) {
    var max = 1, i;
    for (i = 0; i < rows.length; i++) max = Math.max(max, rows[i].count);
    var W = 560, H = 210, left = 30, bottom = 28, top = 18;
    var bw = (W - left - 10) / rows.length;
    var s = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Bookings in the last 7 days">';
    for (i = 0; i <= 2; i++) {
      var gy = top + (H - top - bottom) * (i / 2);
      s += '<line class="grid" x1="' + left + '" x2="' + (W - 10) + '" y1="' + gy + '" y2="' + gy + '"/>';
      s += '<text x="4" y="' + (gy + 4) + '">' + Math.round(max * (1 - i / 2)) + '</text>';
    }
    for (i = 0; i < rows.length; i++) {
      var h = (H - top - bottom) * (rows[i].count / max);
      var x = left + i * bw + bw * 0.22, y = H - bottom - h;
      var label = new Date(rows[i].day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' });
      s += '<rect x="' + x + '" y="' + y + '" width="' + (bw * 0.56) + '" height="' + Math.max(h, 1) + '" rx="5" fill="#17b3a3"/>';
      s += '<text class="val" text-anchor="middle" x="' + (x + bw * 0.28) + '" y="' + (y - 5) + '">' + rows[i].count + '</text>';
      s += '<text text-anchor="middle" x="' + (x + bw * 0.28) + '" y="' + (H - 9) + '">' + esc(label) + '</text>';
    }
    return s + '</svg>';
  }
  function statusBars(rows) {
    if (!rows.length) return '<div class="empty">No bookings yet.</div>';
    var max = 1, i, s = '';
    for (i = 0; i < rows.length; i++) max = Math.max(max, rows[i].count);
    for (i = 0; i < rows.length; i++) {
      var name = (STATUS[rows[i].status] || [rows[i].status])[0];
      s += '<div class="hbar"><span>' + esc(name) + '</span><div class="track"><div class="fill" style="width:' +
        Math.round(rows[i].count / max * 100) + '%"></div></div><span class="n">' + rows[i].count + '</span></div>';
    }
    return s;
  }
  function bookingRows(list, withAction) {
    if (!list.length) return '<div class="empty">No bookings found.</div>';
    var s = '<div class="table-wrap"><table><thead><tr><th>Booking</th><th>Patient / Family</th><th>Hospital</th><th>Appointment</th><th>Partner</th><th>Amount</th><th>Status</th></tr></thead><tbody>';
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      s += '<tr class="click" data-go="#booking/' + b.id + '"><td><strong>' + esc(b.code) + '</strong><div class="sub">' + dt(b.createdAt) + '</div></td>' +
        '<td>' + esc(b.patientName) + '<div class="sub">' + esc(b.familyName || '') + ' ' + esc(b.familyPhone || '') + '</div></td>' +
        '<td>' + esc(b.hospitalName) + '<div class="sub">' + esc(b.department || '') + '</div></td>' +
        '<td>' + dt(b.appointmentTime) + '</td>' +
        '<td>' + (b.attendantName ? esc(b.attendantName) : '<span class="pill orange">Not assigned</span>') + '</td>' +
        '<td>' + rs(b.amount) + '<div class="sub">' + payPill(b.paymentStatus) + '</div></td>' +
        '<td>' + statusPill(b.status) + '</td></tr>';
    }
    return s + '</tbody></table></div>';
  }
  async function dashboardPage() {
    var d = await api('/api/admin/dashboard');
    var c = d.cards;
    var s = '<div class="cards">' +
      card('Total Patients', c.total_patients, '', '#patients') +
      card('Total Partners', c.total_partners, 'c-blue', '#partners') +
      card('Verified Partners', c.verified_partners, 'c-green', '#partners') +
      card('Pending Partner Approvals', c.pending_partners, 'c-orange', '#partners') +
      card('Total Bookings', c.total_bookings, '', '#bookings') +
      card('New Bookings Today', c.new_bookings, 'c-blue', '#bookings') +
      card('Waiting For Partner', c.awaiting_partner, 'c-orange', '#assign') +
      card('Active Visits', c.active_visits, 'c-purple', '#live') +
      card('Completed Visits', c.completed_visits, 'c-green', '#bookings') +
      card('Cancelled Bookings', c.cancelled_bookings, 'c-red', '#bookings') +
      card('Total Revenue', rs(c.total_revenue), 'c-green', '#payments') +
      card('Pending Payments', rs(c.pending_payments), 'c-orange', '#payments') +
      card('Emergency Requests', c.emergency_requests, 'c-red', '#emergency') +
      '</div>';
    s += '<div class="panel"><h2>Quick actions</h2><div class="quick">' +
      '<a class="btn primary" href="#assign">Assign partners</a><a class="btn ghost" href="#bookings">All bookings</a>' +
      '<a class="btn ghost" href="#partners">Partners</a><a class="btn ghost" href="#patients">Patients</a><a class="btn ghost" href="#live">Live tracking</a>' +
      '<a class="btn ghost" href="#payments">Payments</a><a class="btn ghost" href="#emergency">Emergency</a></div></div>';
    s += '<div class="grid-2"><div class="panel"><h2>Bookings in the last 7 days</h2>' + barChart(d.byDay) + '</div>' +
      '<div class="panel"><h2>Bookings by status</h2>' + statusBars(d.byStatus) + '</div></div>';
    s += '<div class="panel"><h2>Recent bookings</h2>' + bookingRows(d.recentBookings) + '</div>';
    s += '<div class="panel"><h2>Partners waiting for approval</h2>' + partnerRows(d.pendingPartners) + '</div>';
    return s;
  }

  // ------------------------------------------------------------------ partners
  var partnerFilter = 'all', partnerSearch = '';
  function partnerRows(list) {
    if (!list.length) return '<div class="empty">No partners found.</div>';
    var s = '<div class="table-wrap"><table><thead><tr><th>Partner</th><th>Joined</th><th>Approval</th><th>Now</th><th>Rating</th><th>Visits done</th><th></th></tr></thead><tbody>';
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      s += '<tr class="click" data-go="#partner/' + p.uid + '"><td><strong>' + esc(p.name) + '</strong><div class="sub">' + esc(p.phone) + '</div></td>' +
        '<td>' + day(p.createdAt) + '</td><td>' + verifiedPill(p) + '</td><td>' + partnerStatusPill(p.status) + '</td>' +
        '<td>' + p.rating.toFixed(1) + '</td><td>' + p.completedJobs + '</td>' +
        '<td>' + (p.verified
          ? '<button class="btn red small" data-act="approve" data-id="' + p.uid + '" data-val="0">Remove approval</button>'
          : '<button class="btn green small" data-act="approve" data-id="' + p.uid + '" data-val="1">Approve</button>') + '</td></tr>';
    }
    return s + '</tbody></table></div>';
  }
  function opt(v, label, cur) { return '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + label + '</option>'; }
  async function partnersPage() {
    var d = await api('/api/admin/partners?filter=' + encodeURIComponent(partnerFilter) + '&q=' + encodeURIComponent(partnerSearch));
    return '<div class="toolbar"><input id="pSearch" placeholder="Search name or mobile" value="' + esc(partnerSearch) + '">' +
      '<select id="pFilter" aria-label="Filter partners">' + opt('all', 'All partners', partnerFilter) + opt('pending', 'Pending approval', partnerFilter) +
      opt('verified', 'Verified', partnerFilter) + opt('online', 'Online now', partnerFilter) + '</select>' +
      '<button class="btn ghost" data-act="pSearch">Search</button><div class="spacer"></div>' +
      '<button class="btn primary" data-act="toggleAdd">Add partner</button></div>' +
      '<div id="addPartner" class="panel hidden"><h2>Add partner</h2><div class="actions">' +
      '<input id="apName" placeholder="Full name" style="max-width:220px"><input id="apPhone" placeholder="10 digit mobile" maxlength="10" inputmode="numeric" style="max-width:180px">' +
      '<input id="apVehicle" placeholder="Vehicle number (optional)" style="max-width:220px"><button class="btn green" data-act="addPartner">Save</button></div>' +
      '<p class="muted">The partner then logs in to the Partner app with this number and OTP.</p></div>' +
      '<div class="panel">' + partnerRows(d.partners) + '</div>';
  }

  function isUrl(v) { return typeof v === 'string' && /^https?:\/\//i.test(v); }
  function renderValue(v) {
    if (v == null || v === '') return '<span class="muted">-</span>';
    if (isUrl(v)) {
      if (/\.(png|jpe?g|webp)(\?|$)/i.test(v)) return '<a href="' + esc(v) + '" target="_blank" rel="noopener"><img class="thumb" src="' + esc(v) + '" alt="Uploaded file"></a>';
      return '<a href="' + esc(v) + '" target="_blank" rel="noopener">Open file</a>';
    }
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (Array.isArray(v)) {
      if (!v.length) return '<span class="muted">-</span>';
      if (typeof v[0] !== 'object') return esc(v.join(', '));
      return v.map(function (x) { return '<div class="data-block">' + renderObject(x) + '</div>'; }).join('');
    }
    if (typeof v === 'object') return renderObject(v);
    return esc(v);
  }
  function prettyKey(k) {
    return String(k).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, function (c) { return c.toUpperCase(); });
  }
  function renderObject(o) {
    var keys = Object.keys(o || {});
    if (!keys.length) return '<span class="muted">-</span>';
    return '<dl class="kv">' + keys.map(function (k) { return '<dt>' + esc(prettyKey(k)) + '</dt><dd>' + renderValue(o[k]) + '</dd>'; }).join('') + '</dl>';
  }

  async function partnerPage(id) {
    var d = await api('/api/admin/partners/' + encodeURIComponent(id));
    var p = d.partner;
    var s = '<a class="back" href="#partners">&larr; Back to partners</a>';
    s += '<div class="head-row"><h2>' + esc(p.name) + '</h2>' + verifiedPill(p) + partnerStatusPill(p.status) + (p.blocked ? '<span class="pill red">Blocked</span>' : '') + '<div class="spacer"></div>' +
      (p.verified
        ? '<button class="btn red" data-act="approve" data-id="' + p.uid + '" data-val="0">Remove approval</button>'
        : '<button class="btn green" data-act="approve" data-id="' + p.uid + '" data-val="1">Approve partner</button>') +
      (p.blocked ? '<button class="btn green" data-act="block" data-id="' + p.uid + '" data-val="0">Unblock account</button>'
        : '<button class="btn red" data-act="block" data-id="' + p.uid + '" data-val="1">Block account</button>') + '</div>';
    s += '<div class="grid-2"><div class="panel"><h2>Profile</h2><dl class="kv">' +
      '<dt>Mobile</dt><dd>' + esc(p.phone) + '</dd><dt>Email</dt><dd>' + esc(p.email || '-') + '</dd>' +
      '<dt>Joined</dt><dd>' + dt(p.createdAt) + '</dd><dt>Vehicle</dt><dd>' + esc(p.vehicle || '-') + '</dd>' +
      '<dt>ID verified</dt><dd>' + (p.idVerified ? 'Yes' : 'No') + '</dd><dt>Police verified</dt><dd>' + (p.policeVerified ? 'Yes' : 'No') + '</dd>' +
      '<dt>Photo</dt><dd>' + renderValue(p.photoUrl) + '</dd><dt>Training certificate</dt><dd>' + renderValue(p.trainingCert) + '</dd></dl></div>' +
      '<div class="panel"><h2>Performance</h2><dl class="kv">' +
      '<dt>Rating</dt><dd>' + p.rating.toFixed(1) + ' / 5</dd><dt>Visits completed</dt><dd>' + p.completedJobs + '</dd>' +
      '<dt>Active visits</dt><dd>' + p.activeJobs + '</dd><dt>Requests rejected</dt><dd>' + d.rejections.length + '</dd>' +
      '<dt>Last location</dt><dd>' + (p.lat != null ? '<a target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + p.lat + ',' + p.lng + '">Open in Google Maps</a>' : '-') + '</dd></dl></div></div>';

    s += '<div class="panel"><h2>Documents, bank and profile details saved by the partner</h2>';
    if (!d.data.length) s += '<div class="empty">The partner has not submitted any details yet.</div>';
    else {
      s += '<p class="muted">Check these before approving. Updated times are shown for each block.</p>';
      for (var i = 0; i < d.data.length; i++) {
        s += '<div class="data-block"><h3>' + esc(prettyKey(d.data[i].key)) + ' <span class="muted">(updated ' + dt(d.data[i].updatedAt) + ')</span></h3>' + renderValue(d.data[i].value) + '</div>';
      }
    }
    s += '</div>';
    s += '<div class="panel"><h2>Bonus or deduction</h2><div class="actions">' +
      '<select id="adjKind" aria-label="Type">' + opt('bonus', 'Bonus (add)', 'bonus') + opt('incentive', 'Incentive (add)', '') + opt('compensation', 'Compensation (add)', '') +
      opt('penalty', 'Penalty (deduct)', '') + opt('tds', 'TDS (deduct)', '') + '</select>' +
      '<input id="adjAmt" inputmode="numeric" placeholder="Amount in Rs" style="max-width:140px" aria-label="Amount">' +
      '<input id="adjReason" placeholder="Reason" style="max-width:280px" aria-label="Reason">' +
      '<button class="btn primary" data-act="adjust" data-id="' + p.uid + '">Save</button></div>' +
      '<p class="muted" style="margin:8px 0 0">This shows in the partner app under Earnings.</p></div>';
    s += '<div class="panel"><h2>Work history</h2>' + bookingRows(d.jobs) + '</div>';
    if (d.rejections.length) {
      s += '<div class="panel"><h2>Rejected requests</h2><div class="table-wrap"><table><thead><tr><th>Booking</th><th>Reason</th><th>When</th></tr></thead><tbody>' +
        d.rejections.map(function (r) { return '<tr><td>' + esc(r.code) + '</td><td>' + esc(r.reason) + '</td><td>' + dt(r.at) + '</td></tr>'; }).join('') + '</tbody></table></div></div>';
    }
    return s;
  }

  // ------------------------------------------------------------------ bookings
  var bookingFilter = '', bookingSearch = '';
  async function bookingsPage() {
    var d = await api('/api/admin/bookings?status=' + encodeURIComponent(bookingFilter) + '&q=' + encodeURIComponent(bookingSearch));
    var o = opt('', 'All bookings', bookingFilter) + opt('unassigned', 'Waiting for partner', bookingFilter) + opt('active', 'In progress', bookingFilter);
    Object.keys(STATUS).forEach(function (k) { o += opt(k, STATUS[k][0], bookingFilter); });
    return '<div class="toolbar"><input id="bSearch" placeholder="Search booking ID, patient, hospital, mobile" value="' + esc(bookingSearch) + '">' +
      '<select id="bFilter" aria-label="Filter bookings">' + o + '</select><button class="btn ghost" data-act="bSearch">Search</button>' +
      '<span class="muted">' + d.bookings.length + ' booking(s)</span></div><div class="panel">' + bookingRows(d.bookings) + '</div>';
  }

  function partnerOptions(list, currentId) {
    var s = '<option value="">Choose a partner</option>';
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var tags = [p.verified ? 'verified' : 'NOT verified', (PSTATUS[p.status] || [p.status])[0].toLowerCase(), p.rating.toFixed(1) + ' rating'];
      if (p.activeJobs) tags.push(p.activeJobs + ' active visit(s)');
      if (p.rejectedThis) tags.push('rejected this booking');
      s += '<option value="' + p.uid + '"' + (p.uid === currentId ? ' selected' : '') + '>' + esc(p.name) + ' - ' + esc(tags.join(', ')) + '</option>';
    }
    return s;
  }

  async function bookingPage(id) {
    var both = await Promise.all([
      api('/api/admin/bookings/' + encodeURIComponent(id)),
      api('/api/admin/partners/available?bookingId=' + encodeURIComponent(id))
    ]);
    var d = both[0], partners = both[1].partners, b = d.booking;
    var canAssign = ['pendingVerification', 'confirmed', 'attendantAssigned'].indexOf(b.status) >= 0;
    var finished = ['completed', 'rated', 'cancelled', 'noShow'].indexOf(b.status) >= 0;

    var s = '<a class="back" href="#bookings">&larr; Back to bookings</a>';
    s += '<div class="head-row"><h2>Booking ' + esc(b.code) + '</h2>' + statusPill(b.status) + payPill(b.paymentStatus) + '</div>';

    s += '<div class="panel"><h2>Actions</h2><div class="actions">';
    if (b.status === 'pendingVerification') {
      s += '<button class="btn green" data-act="verify" data-id="' + b.id + '">Confirm booking (call-back done)</button>';
    }
    if (canAssign) {
      s += '<select id="assignSel" aria-label="Partner to assign">' + partnerOptions(partners, b.attendantUid) + '</select>' +
        '<button class="btn primary" data-act="assign" data-id="' + b.id + '" data-sel="assignSel">' + (b.attendantUid ? 'Change partner' : 'Assign partner') + '</button>';
    }
    if (b.status === 'attendantAssigned') s += '<button class="btn ghost" data-act="unassign" data-id="' + b.id + '">Remove partner</button>';
    if (!finished) {
      s += '<button class="btn red" data-act="status" data-id="' + b.id + '" data-val="cancelled">Cancel booking</button>' +
        '<button class="btn red" data-act="status" data-id="' + b.id + '" data-val="noShow">Mark no-show</button>';
    }
    if (finished) s += '<span class="muted">This booking is finished. No actions available.</span>';
    s += '</div>';
    if (b.status === 'pendingVerification' && b.paymentStatus === 'pending') {
      s += '<p class="note" style="margin-top:12px">The advance is not paid yet. Confirming records the call-back, but the booking moves to Confirmed only after payment.</p>';
    }
    var paidTotal = 0;
    d.payments.forEach(function (p) { if (p.status === 'success' && p.kind !== 'refund') paidTotal += p.amount; });
    if (paidTotal > 0 && b.paymentStatus !== 'refunded') {
      s += '<div class="actions" style="margin-top:12px"><span class="muted">Refund to customer wallet:</span>' +
        '<input id="refundAmt" inputmode="numeric" value="' + paidTotal + '" style="max-width:110px" aria-label="Refund amount">' +
        '<input id="refundNote" placeholder="Reason (optional)" style="max-width:240px" aria-label="Refund reason">' +
        '<button class="btn ghost" data-act="refund" data-id="' + b.id + '">Refund</button></div>' +
        '<p class="muted" style="margin:8px 0 0">Paid so far: ' + rs(paidTotal) + '. Cancelling does not refund by itself; use Refund when money should go back.</p>';
    }
    if (b.paymentStatus === 'refunded') s += '<p class="muted" style="margin:10px 0 0">This booking has been refunded to the customer wallet.</p>';
    s += '</div>';

    s += '<div class="grid-2"><div class="panel"><h2>Patient and family</h2><dl class="kv">' +
      '<dt>Patient</dt><dd>' + esc(b.patientName) + '</dd>' +
      (d.patient ? '<dt>Age / Gender</dt><dd>' + esc(d.patient.age) + ' / ' + esc(d.patient.gender) + '</dd><dt>Condition</dt><dd>' + esc(d.patient.condition || '-') + '</dd>' +
        '<dt>Mobility</dt><dd>' + esc(d.patient.mobility) + '</dd><dt>Emergency contact</dt><dd>' + esc(d.patient.emergencyContact) + '</dd>' : '') +
      '<dt>Booked by</dt><dd>' + (d.family ? '<a href="#family/' + b.familyUid + '">' + esc(d.family.name) + '</a>' : '-') + '</dd><dt>Family mobile</dt><dd>' + esc(d.family ? d.family.phone : '-') + '</dd></dl></div>' +
      '<div class="panel"><h2>Hospital and appointment</h2><dl class="kv">' +
      '<dt>Hospital</dt><dd>' + esc(b.hospitalName) + '</dd><dt>Address</dt><dd>' + esc(d.hospital ? d.hospital.address : '-') + '</dd>' +
      '<dt>Department</dt><dd>' + esc(b.department || '-') + '</dd><dt>Appointment</dt><dd>' + dt(b.appointmentTime) + '</dd>' +
      '<dt>Appointment proof</dt><dd>' + renderValue(b.proofUrl) + '</dd></dl></div></div>';

    s += '<div class="grid-2"><div class="panel"><h2>Pickup and drop</h2><dl class="kv">' +
      '<dt>Pickup time</dt><dd>' + dt(b.pickupTime) + '</dd><dt>Pickup address</dt><dd>' + esc(b.pickupAddress) + '</dd>' +
      '<dt>Landmark</dt><dd>' + esc(b.landmark || '-') + '</dd><dt>Return address</dt><dd>' + esc(b.returnAddress || '-') + '</dd>' +
      '<dt>Instructions</dt><dd>' + esc(b.instructions || '-') + '</dd></dl></div>' +
      '<div class="panel"><h2>Payment</h2><dl class="kv">' +
      '<dt>Total amount</dt><dd>' + rs(b.amount) + '</dd><dt>Advance</dt><dd>' + rs(b.advanceAmount) + '</dd>' +
      '<dt>Balance</dt><dd>' + rs(b.amount - b.advanceAmount) + '</dd><dt>Status</dt><dd>' + payPill(b.paymentStatus) + '</dd>' +
      '<dt>Services</dt><dd>' + esc((b.services && b.services.length) ? b.services.map(function (x) { return typeof x === 'string' ? x : (x.label || x.key || ''); }).join(', ') : b.serviceType) + '</dd></dl>' +
      (d.payments.length ? '<div class="table-wrap" style="margin-top:10px"><table style="min-width:0"><thead><tr><th>When</th><th>Type</th><th>Method</th><th>Amount</th><th>Result</th></tr></thead><tbody>' +
        d.payments.map(function (p) { return '<tr><td>' + dt(p.at) + '</td><td>' + esc(p.kind) + '</td><td>' + esc(p.method || '-') + '</td><td>' + rs(p.amount) + '</td><td>' + esc(p.status) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '') +
      '</div></div>';

    s += '<div class="grid-2"><div class="panel"><h2>Partner</h2><dl class="kv">' +
      '<dt>Assigned partner</dt><dd>' + (b.attendantName ? '<a href="#partner/' + b.attendantUid + '">' + esc(b.attendantName) + '</a>' : 'Not assigned') + '</dd>' +
      '<dt>Partner mobile</dt><dd>' + esc(b.attendantPhone || '-') + '</dd>' +
      '<dt>Service started</dt><dd>' + dt(b.serviceStartedAt) + '</dd>' +
      '<dt>Handover OTP</dt><dd>' + esc(d.otps.handover || '-') + '</dd>' +
      '<dt>Rating</dt><dd>' + (b.rating ? b.rating + ' / 5' : '-') + (b.ratingNote ? ' - ' + esc(b.ratingNote) : '') + '</dd>' +
      '<dt>Last location</dt><dd>' + (b.attendantLat != null ? '<a target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + b.attendantLat + ',' + b.attendantLng + '">Open in Google Maps</a>' : '-') + '</dd></dl>' +
      (d.rejections.length ? '<h2 style="margin-top:14px">Partners who rejected</h2>' + d.rejections.map(function (r) {
        return '<div class="data-block"><strong>' + esc(r.name) + '</strong> <span class="muted">' + esc(r.phone) + ' - ' + dt(r.at) + '</span><div>' + esc(r.reason) + '</div></div>';
      }).join('') : '') + '</div>' +
      '<div class="panel"><h2>Visit progress</h2>' + (b.steps.length ? '<ul class="steps">' + b.steps.map(function (st) {
        return '<li><span class="dot' + (st.done ? ' on' : '') + '"></span><span>' + esc(st.label) + '</span><span class="spacer"></span><span class="muted">' + (st.done ? dt(st.time) : 'Pending') + '</span>' +
          (st.photoUrl ? ' <a href="' + esc(st.photoUrl) + '" target="_blank" rel="noopener">Photo</a>' : '') + '</li>';
      }).join('') + '</ul>' : '<div class="empty">No steps.</div>') + '</div></div>';
    return s;
  }

  // ------------------------------------------------------------------ assignment
  async function assignPage() {
    var both = await Promise.all([api('/api/admin/bookings?status=unassigned'), api('/api/admin/partners/available')]);
    var list = both[0].bookings, partners = both[1].partners;
    var s = '<p class="muted">Bookings that do not have a partner yet. Partners can also accept confirmed bookings themselves in the Partner app; use this page to assign one manually.</p>';
    if (!list.length) return s + '<div class="panel"><div class="empty">No bookings are waiting for a partner.</div></div>';
    s += '<div class="panel"><div class="table-wrap"><table><thead><tr><th>Booking</th><th>Patient</th><th>Hospital</th><th>Appointment</th><th>Status</th><th>Assign to</th></tr></thead><tbody>';
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      s += '<tr><td><a href="#booking/' + b.id + '"><strong>' + esc(b.code) + '</strong></a><div class="sub">' + payPill(b.paymentStatus) + '</div></td>' +
        '<td>' + esc(b.patientName) + '<div class="sub">' + esc(b.familyPhone || '') + '</div></td>' +
        '<td>' + esc(b.hospitalName) + '</td><td>' + dt(b.appointmentTime) + '</td><td>' + statusPill(b.status) + '</td>' +
        '<td><div class="actions"><select id="sel_' + b.id + '" aria-label="Partner for ' + esc(b.code) + '">' + partnerOptions(partners, null) + '</select>' +
        '<button class="btn primary small" data-act="assign" data-id="' + b.id + '" data-sel="sel_' + b.id + '">Assign</button></div></td></tr>';
    }
    return s + '</tbody></table></div></div>';
  }


  // ------------------------------------------------------------------ patients (family accounts)
  var familySearch = '', familyFilter = 'all';
  async function familiesPage() {
    var d = await api('/api/admin/families?filter=' + familyFilter + '&q=' + encodeURIComponent(familySearch));
    var s = '<div class="toolbar"><input id="fSearch" placeholder="Search name, mobile, email or patient name" value="' + esc(familySearch) + '">' +
      '<select id="fFilter" aria-label="Filter accounts">' + opt('all', 'All accounts', familyFilter) + opt('blocked', 'Blocked only', familyFilter) + '</select>' +
      '<button class="btn ghost" data-act="fSearch">Search</button><span class="muted">' + d.families.length + ' account(s)</span></div><div class="panel">';
    if (!d.families.length) return s + '<div class="empty">No accounts found.</div></div>';
    s += '<div class="table-wrap"><table><thead><tr><th>Account</th><th>Joined</th><th>Patients</th><th>Bookings</th><th>Paid</th><th>Wallet</th><th>Status</th></tr></thead><tbody>';
    d.families.forEach(function (f) {
      s += '<tr class="click" data-go="#family/' + f.uid + '"><td><strong>' + esc(f.name) + '</strong><div class="sub">' + esc(f.phone) + (f.email ? ' - ' + esc(f.email) : '') + '</div></td>' +
        '<td>' + day(f.createdAt) + '</td><td>' + f.patientCount + '</td><td>' + f.bookingCount + '</td><td>' + rs(f.totalPaid) + '</td><td>' + rs(f.walletBalance) + '</td>' +
        '<td>' + (f.blocked ? '<span class="pill red">Blocked</span>' : '<span class="pill green">Active</span>') + '</td></tr>';
    });
    return s + '</tbody></table></div></div>';
  }
  function txRows(list) {
    if (!list.length) return '<div class="empty">No wallet transactions.</div>';
    var T = { credit: ['Added', 'green'], debit: ['Spent', 'red'], refund: ['Refund', 'blue'] };
    return '<div class="table-wrap"><table style="min-width:0"><thead><tr><th>When</th><th>Type</th><th>Note</th><th>Amount</th></tr></thead><tbody>' +
      list.map(function (t) {
        var x = T[t.type] || [t.type, ''];
        return '<tr><td>' + dt(t.date) + '</td><td><span class="pill ' + x[1] + '">' + esc(x[0]) + '</span></td><td>' + esc(t.note || '') + '</td><td>' + (t.type === 'debit' ? '- ' : '+ ') + rs(t.amount) + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  async function familyPage(id) {
    var d = await api('/api/admin/families/' + encodeURIComponent(id));
    var f = d.family;
    var s = '<a class="back" href="#patients">&larr; Back to patients</a>';
    s += '<div class="head-row"><h2>' + esc(f.name) + '</h2>' + (f.blocked ? '<span class="pill red">Blocked</span>' : '<span class="pill green">Active</span>') + '<div class="spacer"></div>' +
      (f.blocked ? '<button class="btn green" data-act="block" data-id="' + f.uid + '" data-val="0">Unblock account</button>'
        : '<button class="btn red" data-act="block" data-id="' + f.uid + '" data-val="1">Block account</button>') + '</div>';
    s += '<div class="grid-2"><div class="panel"><h2>Registration details</h2><dl class="kv">' +
      '<dt>Mobile</dt><dd>' + esc(f.phone) + (f.phoneVerified ? ' <span class="pill green">Verified</span>' : ' <span class="pill orange">Not verified</span>') + '</dd>' +
      '<dt>Email</dt><dd>' + esc(f.email || '-') + '</dd><dt>Account type</dt><dd>' + esc(prettyKey(f.accountType)) + '</dd>' +
      '<dt>Joined</dt><dd>' + dt(f.createdAt) + '</dd><dt>Bookings</dt><dd>' + f.bookingCount + '</dd><dt>Total paid</dt><dd>' + rs(f.totalPaid) + '</dd></dl>' +
      (d.profile ? '<h2 style="margin-top:14px">Profile details</h2>' + renderValue(d.profile) : '') + '</div>';
    var m = d.membership, mActive = m && m.plan && m.expiry && new Date(m.expiry) > new Date();
    s += '<div class="panel"><h2>Wallet</h2><dl class="kv"><dt>Balance</dt><dd><strong>' + rs(d.wallet.balance) + '</strong></dd>' +
      '<dt>Membership</dt><dd>' + (mActive ? esc(prettyKey(m.plan)) + ' until ' + day(m.expiry) : 'None') + '</dd></dl>' +
      '<div class="actions" style="margin-top:12px"><input id="wAmt" inputmode="numeric" placeholder="Amount in Rs" style="max-width:140px" aria-label="Amount">' +
      '<input id="wNote" placeholder="Reason (required)" style="max-width:220px" aria-label="Reason">' +
      '<button class="btn green small" data-act="wallet" data-id="' + f.uid + '" data-val="1">Add</button>' +
      '<button class="btn red small" data-act="wallet" data-id="' + f.uid + '" data-val="-1">Deduct</button></div>' +
      '<p class="muted" style="margin:8px 0 0">Every adjustment is recorded with your admin account and shown to the customer in their wallet history.</p></div></div>';
    s += '<div class="panel"><h2>Membership</h2><dl class="kv"><dt>Current plan</dt><dd>' +
      (mActive ? '<span class="pill green">' + esc(prettyKey(m.plan)) + '</span> valid until ' + day(m.expiry) : '<span class="pill">No active membership</span>') + '</dd></dl>' +
      '<div class="actions" style="margin-top:12px"><input id="mReason" placeholder="Reason (required)" style="max-width:240px" aria-label="Reason">' +
      (mActive
        ? '<input id="mDays" inputmode="numeric" placeholder="Days" style="max-width:90px" aria-label="Days to add">' +
          '<button class="btn green small" data-act="member" data-id="' + f.uid + '" data-val="extend">Add days</button>' +
          '<button class="btn red small" data-act="member" data-id="' + f.uid + '" data-val="cancel">Cancel membership</button>'
        : '<button class="btn green small" data-act="member" data-id="' + f.uid + '" data-val="monthly">Give Monthly (30 days)</button>' +
          '<button class="btn green small" data-act="member" data-id="' + f.uid + '" data-val="yearly">Give Yearly (365 days)</button>') + '</div>' +
      '<p class="muted" style="margin:8px 0 0">A plan given here is free for the customer. It is recorded with your admin account and shown in their membership history.</p>' +
      ((m && m.history && m.history.length) ? '<div class="table-wrap" style="margin-top:10px"><table style="min-width:0"><thead><tr><th>When</th><th>Plan</th><th>How</th><th>Amount</th></tr></thead><tbody>' +
        m.history.slice(0, 20).map(function (h) { return '<tr><td>' + dt(h.date) + '</td><td>' + esc(prettyKey(h.plan || '-')) + '</td><td>' + viaLabel(h.via) + (h.note ? '<div class="sub">' + esc(h.note) + '</div>' : '') + '</td><td>' + rs(h.amount) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '') + '</div>';
    s += '<div class="panel"><h2>Patients and family members</h2>';
    if (!d.patients.length) s += '<div class="empty">No patients added.</div>';
    else {
      s += '<div class="table-wrap"><table><thead><tr><th>Name</th><th>Age / Gender</th><th>Condition</th><th>Mobility</th><th>Allergies</th><th>Emergency contact</th></tr></thead><tbody>' +
        d.patients.map(function (p) {
          return '<tr><td><strong>' + esc(p.name) + '</strong></td><td>' + esc(p.age) + ' / ' + esc(p.gender) + '</td><td>' + esc(p.condition || '-') + '</td><td>' + esc(prettyKey(p.mobility)) + '</td><td>' + esc(p.allergies || '-') + '</td><td>' + esc(p.emergencyContact) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    s += '</div><div class="panel"><h2>Booking history</h2>' + bookingRows(d.bookings) + '</div>';
    s += '<div class="grid-2"><div class="panel"><h2>Payment history</h2>' + (d.payments.length
      ? '<div class="table-wrap"><table style="min-width:0"><thead><tr><th>When</th><th>Booking</th><th>Type</th><th>Amount</th><th>Result</th></tr></thead><tbody>' +
        d.payments.map(function (p) { return '<tr><td>' + dt(p.at) + '</td><td>' + esc(p.code) + '</td><td>' + esc(p.kind) + '</td><td>' + rs(p.amount) + '</td><td>' + esc(p.status) + '</td></tr>'; }).join('') + '</tbody></table></div>'
      : '<div class="empty">No payments.</div>') + '</div><div class="panel"><h2>Wallet history</h2>' + txRows(d.wallet.transactions) + '</div></div>';
    return s;
  }

  // ------------------------------------------------------------------ payments
  var payTab = 'tx', payKind = '', payStatus = '', paySearch = '', payoutStatus = 'processing';
  var PAYSTATUS = { success: 'green', failed: 'red', created: 'orange', processing: 'orange', paid: 'green' };
  async function paymentsPage() {
    var d = await api('/api/admin/payments?kind=' + payKind + '&status=' + payStatus + '&q=' + encodeURIComponent(paySearch));
    var m = d.summary;
    var s = '<div class="cards">' + card('Collected from customers', rs(m.collected), 'c-green') + card('Refunded', rs(m.refunded), 'c-red') +
      card('Balance due from customers', rs(m.balanceDue), 'c-orange') + card('Partner earnings (' + m.sharePercent + '%)', rs(m.partnerEarnings), 'c-blue') +
      card('Platform share (' + (100 - m.sharePercent) + '%)', rs(m.platformShare), '') + card('Payouts requested', rs(m.payoutsPending), 'c-orange') +
      card('Payouts paid', rs(m.payoutsPaid), 'c-green') + card('Failed transactions', m.failedCount, 'c-red') + '</div>';
    s += '<p class="muted">Partner earnings and platform share are calculated on completed visits only.</p>';
    s += '<div class="toolbar" style="margin-top:14px"><button class="btn ' + (payTab === 'tx' ? 'primary' : 'ghost') + '" data-act="payTab" data-val="tx">Customer transactions</button>' +
      '<button class="btn ' + (payTab === 'payouts' ? 'primary' : 'ghost') + '" data-act="payTab" data-val="payouts">Partner payouts</button></div>';
    if (payTab === 'tx') {
      s += '<div class="toolbar"><input id="paySearch" placeholder="Search booking ID, name or mobile" value="' + esc(paySearch) + '">' +
        '<select id="payKind" aria-label="Payment type">' + opt('', 'All types', payKind) + opt('advance', 'Advance', payKind) + opt('balance', 'Balance', payKind) + opt('refund', 'Refund', payKind) + '</select>' +
        '<select id="payStatus" aria-label="Payment result">' + opt('', 'All results', payStatus) + opt('success', 'Success', payStatus) + opt('failed', 'Failed', payStatus) + opt('created', 'Started, not finished', payStatus) + '</select>' +
        '<button class="btn ghost" data-act="paySearch">Search</button></div><div class="panel">';
      if (!d.payments.length) s += '<div class="empty">No transactions found.</div>';
      else {
        s += '<div class="table-wrap"><table><thead><tr><th>When</th><th>Booking</th><th>Customer</th><th>Type</th><th>Method</th><th>Amount</th><th>Result</th><th>Reference</th></tr></thead><tbody>' +
          d.payments.map(function (p) {
            return '<tr class="click" data-go="#booking/' + p.bookingId + '"><td>' + dt(p.at) + '</td><td><strong>' + esc(p.code) + '</strong></td><td>' + esc(p.familyName) + '<div class="sub">' + esc(p.familyPhone) + '</div></td>' +
              '<td>' + esc(prettyKey(p.kind)) + '</td><td>' + esc(p.method || '-') + '</td><td>' + rs(p.amount) + '</td><td><span class="pill ' + (PAYSTATUS[p.status] || '') + '">' + esc(p.status) + '</span></td>' +
              '<td class="sub">' + esc(p.paymentId || p.orderId || '-') + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      }
      return s + '</div>';
    }
    var po = await api('/api/admin/payouts?status=' + payoutStatus);
    s += '<div class="toolbar"><select id="payoutStatus" aria-label="Payout status">' + opt('processing', 'Waiting to be paid', payoutStatus) + opt('paid', 'Paid', payoutStatus) + opt('failed', 'Failed', payoutStatus) + opt('all', 'All', payoutStatus) + '</select></div><div class="panel">';
    if (!po.payouts.length) return s + '<div class="empty">No payout requests here.</div></div>';
    s += '<p class="muted">Send the money from your bank or UPI app first, then press Mark paid. This page records the payout; it does not move money.</p>' +
      '<div class="table-wrap"><table><thead><tr><th>Requested</th><th>Partner</th><th>Amount</th><th>Method</th><th>Reference</th><th>Status</th><th></th></tr></thead><tbody>' +
      po.payouts.map(function (w) {
        return '<tr><td>' + dt(w.at) + '</td><td><a href="#partner/' + w.partnerId + '"><strong>' + esc(w.name) + '</strong></a><div class="sub">' + esc(w.phone) + ' - open partner for bank details</div></td>' +
          '<td>' + rs(w.amount) + '</td><td>' + esc(String(w.method).toUpperCase()) + '</td><td class="sub">' + esc(w.reference || '-') + '</td>' +
          '<td><span class="pill ' + (PAYSTATUS[w.status] || '') + '">' + esc(w.status === 'processing' ? 'Waiting' : w.status) + '</span>' + (w.paidAt ? '<div class="sub">' + dt(w.paidAt) + '</div>' : '') + '</td>' +
          '<td>' + (w.status === 'processing' ? '<div class="actions"><button class="btn green small" data-act="payout" data-id="' + w.id + '" data-val="paid">Mark paid</button>' +
            '<button class="btn red small" data-act="payout" data-id="' + w.id + '" data-val="failed">Mark failed</button></div>' : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ wallet
  var walletSearch = '';
  async function walletPage() {
    var d = await api('/api/admin/wallets?q=' + encodeURIComponent(walletSearch));
    var s = '<div class="cards">' + card('Total money held in wallets', rs(d.totalBalance), 'c-green') + card('Wallets', d.wallets.length, '') + '</div>';
    s += '<div class="toolbar" style="margin-top:14px"><input id="wSearch" placeholder="Search name or mobile" value="' + esc(walletSearch) + '"><button class="btn ghost" data-act="wSearch">Search</button></div><div class="panel">';
    if (!d.wallets.length) return s + '<div class="empty">No wallets yet. A wallet appears after a customer adds money or gets a refund.</div></div>';
    s += '<p class="muted">Open a customer to see every transaction or to add or deduct money.</p>' +
      '<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Balance</th><th>Added</th><th>Spent</th><th>Refunds</th><th>Transactions</th><th>Last activity</th></tr></thead><tbody>' +
      d.wallets.map(function (w) {
        return '<tr class="click" data-go="#family/' + w.uid + '"><td><strong>' + esc(w.name) + '</strong><div class="sub">' + esc(w.phone) + '</div></td><td><strong>' + rs(w.balance) + '</strong></td>' +
          '<td>' + rs(w.added) + '</td><td>' + rs(w.spent) + '</td><td>' + rs(w.refunded) + '</td><td>' + w.txCount + '</td>' +
          '<td>' + (w.last ? esc(w.last.note || '') + '<div class="sub">' + dt(w.last.date) + '</div>' : '-') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ emergency
  var incidentStatus = 'open';
  var ITYPE = { sos: ['SOS', 'red'], ambulance: ['Ambulance', 'red'], support: ['Support', 'orange'], companion: ['Called partner', 'blue'], family: ['Called family', 'blue'] };
  var ISTATUS = { open: ['Open', 'red'], acknowledged: ['In progress', 'orange'], resolved: ['Resolved', 'green'] };
  async function emergencyPage() {
    var d = await api('/api/admin/incidents?status=' + incidentStatus);
    var s = '<div class="toolbar"><select id="iStatus" aria-label="Filter alerts">' + opt('open', 'Open alerts', incidentStatus) + opt('acknowledged', 'In progress', incidentStatus) +
      opt('resolved', 'Resolved', incidentStatus) + opt('all', 'All (history)', incidentStatus) + '</select><span class="muted">' + d.incidents.length + ' alert(s)</span></div>';
    if (!d.incidents.length) return s + '<div class="panel"><div class="empty">No alerts here.</div></div>';
    d.incidents.forEach(function (i) {
      var t = ITYPE[i.type] || [i.type, ''], st = ISTATUS[i.status] || [i.status, ''];
      s += '<div class="panel"><div class="head-row" style="margin-bottom:10px"><span class="pill ' + t[1] + '">' + esc(t[0]) + '</span><span class="pill ' + st[1] + '">' + esc(st[0]) + '</span>' +
        '<span class="muted">' + dt(i.createdAt) + '</span><div class="spacer"></div>' +
        (i.status === 'open' ? '<button class="btn primary small" data-act="incident" data-id="' + i.id + '" data-val="acknowledged">I am handling this</button>' : '') +
        (i.status !== 'resolved' ? '<button class="btn green small" data-act="incident" data-id="' + i.id + '" data-val="resolved">Mark resolved</button>' : '') + '</div>' +
        '<dl class="kv"><dt>Raised by</dt><dd>' + esc(i.raisedByName || '-') + ' (' + esc(i.raisedByRole === 'attendant' ? 'partner' : 'customer') + ') ' + esc(i.familyPhone || '') + '</dd>' +
        '<dt>Patient</dt><dd>' + esc(i.patientName || '-') + '</dd>' +
        '<dt>Booking</dt><dd>' + (i.bookingId ? '<a href="#booking/' + i.bookingId + '">' + esc(i.bookingCode || 'Open booking') + '</a>' : 'No booking linked') + '</dd>' +
        '<dt>Partner</dt><dd>' + esc(i.attendantName || '-') + ' ' + esc(i.attendantPhone || '') + '</dd>' +
        '<dt>Location of alert</dt><dd>' + (i.lat != null ? '<a target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + i.lat + ',' + i.lng + '">Open in Google Maps</a>' : 'Not shared') + '</dd>' +
        '<dt>Partner location</dt><dd>' + (i.partnerLat != null ? '<a target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + i.partnerLat + ',' + i.partnerLng + '">Open in Google Maps</a>' : '-') + '</dd>' +
        '<dt>Notes</dt><dd>' + (i.note ? esc(i.note).replace(/\n/g, '<br>') : '-') + '</dd>' +
        (i.handledByName ? '<dt>Handled by</dt><dd>' + esc(i.handledByName) + (i.resolvedAt ? ', resolved ' + dt(i.resolvedAt) : '') + '</dd>' : '') + '</dl></div>';
    });
    return s;
  }

  // ------------------------------------------------------------------ live tracking
  async function livePage() {
    var d = await api('/api/admin/live');
    var s = '<p class="muted">Visits in progress right now. This page refreshes by itself every 20 seconds.</p>';
    if (!d.visits.length) return s + '<div class="panel live-grid"><div class="empty">No visits are in progress.</div></div>';
    s += '<div class="grid-2 live-grid" style="margin-top:0">';
    d.visits.forEach(function (b) {
      var done = 0;
      b.steps.forEach(function (st) { if (st.done) done++; });
      s += '<div class="panel" style="margin-top:0"><div class="head-row" style="margin-bottom:8px"><a href="#booking/' + b.id + '"><strong>' + esc(b.code) + '</strong></a>' + statusPill(b.status) +
        '<div class="spacer"></div><span class="muted">' + done + ' of ' + b.steps.length + ' steps</span></div>' +
        '<dl class="kv"><dt>Patient</dt><dd>' + esc(b.patientName) + ' <span class="muted">' + esc(b.familyPhone || '') + '</span></dd>' +
        '<dt>Hospital</dt><dd>' + esc(b.hospitalName) + ' <span class="muted">' + dt(b.appointmentTime) + '</span></dd>' +
        '<dt>Partner</dt><dd>' + esc(b.attendantName || '-') + ' <span class="muted">' + esc(b.attendantPhone || '') + '</span></dd>' +
        '<dt>Partner location</dt><dd>' + (b.attendantLat != null ? '<a target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + b.attendantLat + ',' + b.attendantLng + '">Open in Google Maps</a> <span class="muted">updated ' + dt(b.lastLocationAt) + '</span>' : 'Not shared yet') + '</dd>' +
        '<dt>Pickup OTP check</dt><dd>' + (b.serviceStartedAt ? 'Verified at ' + dt(b.serviceStartedAt) : 'Not verified yet') + '</dd>' +
        '<dt>Handover OTP</dt><dd>' + esc(b.handoverOtp || '-') + ' <span class="muted">(customer confirms at drop)</span></dd></dl>' +
        '<ul class="steps" style="margin-top:10px">' + b.steps.map(function (st) {
          return '<li><span class="dot' + (st.done ? ' on' : '') + '"></span><span>' + esc(st.label) + '</span><span class="spacer"></span><span class="muted">' + (st.done ? dt(st.time) : 'Pending') + '</span></li>';
        }).join('') + '</ul></div>';
    });
    return s + '</div>';
  }


  // =================================================================== PART 3
  function viaLabel(v) {
    if (v === 'cancelled') return '<span class="pill red">Cancelled</span>';
    if (v === 'admin') return '<span class="pill blue">Given by admin</span>';
    return '<span class="pill green">Paid</span> ' + esc(prettyKey(v || ''));
  }

  // ------------------------------------------------------------------ hospitals
  var hospSearch = '', hospFilter = 'all', hospEdit = null, hospList = [];
  function hospitalForm(h) {
    var e = h || {};
    return '<div class="panel"><h2>' + (h ? 'Edit hospital' : 'Add a hospital') + '</h2><div class="form-grid">' +
      '<label>Hospital name<input id="hName" maxlength="120" value="' + esc(e.name || '') + '"></label>' +
      '<label>City<input id="hCity" maxlength="60" value="' + esc(e.city || '') + '"></label>' +
      '<label class="wide">Address (area and road)<input id="hAddress" maxlength="300" value="' + esc(e.address || '') + '"></label>' +
      '<label>Location (latitude, longitude)<input id="hLoc" placeholder="12.9716, 77.5946" value="' + (h ? esc(e.lat + ', ' + e.lng) : '') + '"></label>' +
      '<label>Contact number (optional)<input id="hContact" maxlength="16" value="' + esc(e.contact || '') + '"></label>' +
      '<label class="check"><input type="checkbox" id="hPartnered"' + (e.partnered ? ' checked' : '') + '> Partner hospital (shown first to customers)</label></div>' +
      '<p class="muted" style="margin:10px 0">To get the location: open Google Maps, right-click the hospital, and click the two numbers at the top of the menu to copy them. Paste them here.</p>' +
      '<div class="actions"><button class="btn primary" data-act="hSave"' + (h ? ' data-id="' + h.id + '"' : '') + '>' + (h ? 'Save changes' : 'Add hospital') + '</button>' +
      '<button class="btn ghost" data-act="hCancel">Cancel</button></div></div>';
  }
  async function hospitalsPage() {
    var d = await api('/api/admin/hospitals?filter=' + hospFilter + '&q=' + encodeURIComponent(hospSearch));
    hospList = d.hospitals;
    var t = d.summary;
    var s = '<div class="cards">' + card('Hospitals', t.total, '') + card('Shown in the app', t.active, 'c-green') + card('Partner hospitals', t.partnered, 'c-blue') + card('Cities', t.cities, 'c-purple') + '</div>';
    var editing = null;
    if (hospEdit && hospEdit !== 'new') hospList.forEach(function (h) { if (h.id === hospEdit) editing = h; });
    if (hospEdit === 'new') s += hospitalForm(null);
    else if (editing) s += hospitalForm(editing);
    s += '<div class="toolbar" style="margin-top:14px"><input id="hSearch" placeholder="Search name, area or city" value="' + esc(hospSearch) + '">' +
      '<select id="hFilter" aria-label="Filter hospitals">' + opt('all', 'All hospitals', hospFilter) + opt('active', 'Shown in the app', hospFilter) + opt('inactive', 'Hidden', hospFilter) + opt('partnered', 'Partner hospitals', hospFilter) + '</select>' +
      '<button class="btn ghost" data-act="hSearch">Search</button><div class="spacer"></div>' +
      (hospEdit ? '' : '<button class="btn primary" data-act="hNew">+ Add hospital</button>') + '</div><div class="panel">';
    if (!hospList.length) return s + '<div class="empty">No hospitals found.</div></div>';
    s += '<div class="table-wrap"><table><thead><tr><th>Hospital</th><th>City</th><th>Contact</th><th>Bookings</th><th>Status</th><th>Actions</th></tr></thead><tbody>' +
      hospList.map(function (h) {
        return '<tr><td><strong>' + esc(h.name) + '</strong>' + (h.partnered ? ' <span class="pill blue">Partner</span>' : '') + '<div class="sub">' + esc(h.address) + '</div></td>' +
          '<td>' + esc(h.city) + '</td><td>' + esc(h.contact || '-') + '</td><td>' + h.bookingCount + '<div class="sub">' + h.completedCount + ' completed</div></td>' +
          '<td>' + (h.active ? '<span class="pill green">Shown in app</span>' : '<span class="pill red">Hidden</span>') + '</td>' +
          '<td><div class="actions"><button class="btn ghost small" data-act="hEdit" data-id="' + h.id + '">Edit</button>' +
          '<a class="btn ghost small" target="_blank" rel="noopener" href="https://www.google.com/maps?q=' + encodeURIComponent(h.lat + ',' + h.lng) + '">Map</a>' +
          (h.active ? '<button class="btn red small" data-act="hActive" data-id="' + h.id + '" data-val="0">Hide</button>'
            : '<button class="btn green small" data-act="hActive" data-id="' + h.id + '" data-val="1">Show</button>') + '</div></td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="muted" style="margin:10px 0 0">A hidden hospital cannot be chosen for new bookings. Old bookings keep it. Hospitals are never deleted.</p>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ services
  async function servicesPage() {
    var d = await api('/api/admin/services');
    var total = 0, collected = 0;
    d.services.forEach(function (x) { total += x.total; collected += x.collected; });
    var s = '<div class="cards">' + card('Services', d.services.length, '') + card('Bookings', total, 'c-blue') + card('Money collected', rs(collected), 'c-green') +
      card('Advance taken at booking', d.advancePercent + '%', 'c-orange') + card('Partner share', d.partnerSharePercent + '%', 'c-purple') + '</div>';
    s += '<div class="panel"><h2>Service groups</h2><div class="table-wrap"><table><thead><tr><th>Group</th><th>Bookings</th><th>Collected</th><th>Status</th><th>Action</th></tr></thead><tbody>' +
      d.services.map(function (x) {
        return '<tr><td><strong>' + esc(x.name) + '</strong><div class="sub">' + esc(x.description) + '</div></td>' +
          '<td>' + x.total + '<div class="sub">' + x.completed + ' completed, ' + x.cancelled + ' cancelled</div></td><td>' + rs(x.collected) + '</td>' +
          '<td>' + (x.enabled ? '<span class="pill green">On</span>' : '<span class="pill red">Off</span>') + '</td>' +
          '<td>' + (x.enabled ? '<button class="btn red small" data-act="svc" data-id="' + x.key + '" data-val="0">Switch off</button>'
            : '<button class="btn green small" data-act="svc" data-id="' + x.key + '" data-val="1">Switch on</button>') + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<div class="note" style="margin-top:12px"><strong>Switch off</strong> stops new bookings in that group right away: the customer sees "This service is not available right now". ' +
      'Bookings already made are not changed.</div></div>';
    s += '<div class="panel"><h2>Price list</h2><div class="table-wrap"><table style="min-width:0"><thead><tr><th>Service the customer can choose</th><th>Price (Rs)</th><th>Starting price</th><th>Times booked</th></tr></thead><tbody>' +
      (d.priceList || []).map(function (x) {
        return '<tr><td>' + esc(x.name) + '</td><td><input class="price" data-price="' + esc(x.key) + '" inputmode="numeric" maxlength="6" value="' + x.price + '" aria-label="Price of ' + esc(x.name) + '"></td>' +
          '<td class="sub">' + rs(x.defaultPrice) + '</td><td>' + x.bookings + '</td></tr>';
      }).join('') +
      '<tr><td>Travel charge <span class="muted">(added when the booking includes pickup)</span></td><td><input class="price" id="pTravel" inputmode="numeric" maxlength="6" value="' + d.travelCharge + '" aria-label="Travel charge"></td><td class="sub">' + rs(d.defaultTravelCharge) + '</td><td>-</td></tr>' +
      '<tr><td>Handling charge <span class="muted">(added to every booking)</span></td><td><input class="price" id="pHandling" inputmode="numeric" maxlength="6" value="' + d.handlingCharge + '" aria-label="Handling charge"></td><td class="sub">' + rs(d.defaultHandlingCharge) + '</td><td>-</td></tr>' +
      '</tbody></table></div>' +
      '<div class="actions" style="margin-top:12px"><button class="btn primary" data-act="priceSave">Save prices</button></div>' +
      '<div class="note" style="margin-top:12px">A booking total = chosen services + travel charge + handling charge - coupon. The customer pays ' + d.advancePercent + '% when booking and the rest after the visit.<br>' +
      '<strong>When you save new prices:</strong> new bookings use them at once, and the patient app shows them the next time it is opened. Bookings already made keep their old amount. ' +
      'If a customer is in the middle of booking with the old price, the app tells them the price changed and shows the new total before they pay.<br>' +
      'Customers need the latest version of the patient app for this. Older versions keep showing the starting prices, and their bookings are refused if a price is different.</div>' +
      '<h2 style="margin-top:16px">Coupons</h2><div class="table-wrap"><table style="min-width:0"><thead><tr><th>Code</th><th>What it gives</th></tr></thead><tbody>' +
      (d.coupons || []).map(function (x) { return '<tr><td><strong>' + esc(x.code) + '</strong></td><td>' + esc(x.what) + '</td></tr>'; }).join('') + '</tbody></table></div>' +
      '<p class="muted" style="margin:10px 0 0">Coupons are built into the app and the server, so changing them needs an app update.</p></div>';
    return s;
  }

  // ------------------------------------------------------------------ documents
  var docSearch = '', docCat = '';
  var DOCCAT = { appointment: 'Appointment', prescription: 'Prescription', lab: 'Lab report', scan: 'Scan', billing: 'Bill', hospital: 'Hospital paper', other: 'Other' };
  async function documentsPage() {
    var d = await api('/api/admin/documents?category=' + encodeURIComponent(docCat) + '&q=' + encodeURIComponent(docSearch));
    var s = '<div class="cards">' + card('All documents', d.total, '');
    Object.keys(DOCCAT).forEach(function (k) { if (d.counts[k]) s += card(DOCCAT[k], d.counts[k], 'c-blue'); });
    s += '</div><div class="toolbar" style="margin-top:14px"><input id="dSearch" placeholder="Search title, customer, patient or booking ID" value="' + esc(docSearch) + '">' +
      '<select id="dCat" aria-label="Document type">' + opt('', 'All types', docCat);
    Object.keys(DOCCAT).forEach(function (k) { s += opt(k, DOCCAT[k], docCat); });
    s += '</select><button class="btn ghost" data-act="dSearch">Search</button><span class="muted">' + d.documents.length + ' shown</span></div><div class="panel">';
    if (!d.documents.length) return s + '<div class="empty">No documents found. Documents appear here when customers upload them in the app.</div></div>';
    s += '<div class="table-wrap"><table><thead><tr><th>Document</th><th>Type</th><th>Customer</th><th>Patient</th><th>Booking</th><th>Uploaded</th><th>Actions</th></tr></thead><tbody>' +
      d.documents.map(function (x) {
        return '<tr><td><strong>' + esc(x.title) + '</strong>' + (x.subtype ? '<div class="sub">' + esc(x.subtype) + '</div>' : '') + '</td>' +
          '<td><span class="pill blue">' + esc(DOCCAT[x.category] || x.category) + '</span></td>' +
          '<td><a href="#family/' + x.familyUid + '">' + esc(x.familyName) + '</a><div class="sub">' + esc(x.familyPhone) + '</div></td>' +
          '<td>' + esc(x.patientName || '-') + '</td><td>' + (x.bookingId ? '<a href="#booking/' + x.bookingId + '">' + esc(x.bookingCode) + '</a>' : '-') + '</td><td>' + dt(x.createdAt) + '</td>' +
          '<td><div class="actions">' + (isUrl(x.url) ? '<a class="btn ghost small" target="_blank" rel="noopener" href="' + esc(x.url) + '">Open</a>' : '') +
          '<button class="btn red small" data-act="docDel" data-id="' + x.id + '">Delete</button></div></td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="muted" style="margin:10px 0 0">These are private medical papers. Open one only when it is needed for a booking or a support request. Deleting removes it from the customer app too and cannot be undone.</p>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ membership
  var memSearch = '', memFilter = 'all';
  async function membershipPage() {
    var d = await api('/api/admin/memberships?filter=' + memFilter + '&q=' + encodeURIComponent(memSearch));
    var t = d.summary;
    var s = '<div class="cards">' + card('Active Monthly', t.activeMonthly, 'c-green') + card('Active Yearly', t.activeYearly, 'c-green') + card('Ending within 7 days', t.expiringSoon, 'c-orange') +
      card('Expired or cancelled', t.expired, 'c-red') + card('Membership money collected', rs(t.collected), 'c-blue') + '</div>';
    s += '<div class="panel"><h2>Plans</h2><div class="table-wrap"><table style="min-width:0"><thead><tr><th>Plan</th><th>Price</th><th>Valid for</th><th>Booking discount</th></tr></thead><tbody>' +
      Object.keys(d.plans).map(function (k) { var p = d.plans[k]; return '<tr><td><strong>' + esc(p.label) + '</strong></td><td>' + rs(p.price) + '</td><td>' + p.days + ' days</td><td>' + p.discount + '%</td></tr>'; }).join('') +
      '</tbody></table></div><p class="muted" style="margin:10px 0 0">Plan prices and discounts are built into the patient app, so changing them needs an app update.</p></div>';
    s += '<div class="toolbar" style="margin-top:14px"><input id="mSearch" placeholder="Search name or mobile" value="' + esc(memSearch) + '">' +
      '<select id="mFilter" aria-label="Filter members">' + opt('all', 'All members', memFilter) + opt('active', 'Active', memFilter) + opt('expired', 'Expired or cancelled', memFilter) + '</select>' +
      '<button class="btn ghost" data-act="mSearch">Search</button><span class="muted">' + d.members.length + ' member(s)</span></div><div class="panel">';
    if (!d.members.length) return s + '<div class="empty">No members found. To give a customer a free plan, open them in Patient Management.</div></div>';
    s += '<p class="muted">Open a customer to add days, cancel, or give a plan.</p>' +
      '<div class="table-wrap"><table><thead><tr><th>Customer</th><th>Plan</th><th>Started</th><th>Valid until</th><th>Paid so far</th><th>Last activity</th></tr></thead><tbody>' +
      d.members.map(function (m) {
        return '<tr class="click" data-go="#family/' + m.uid + '"><td><strong>' + esc(m.name) + '</strong><div class="sub">' + esc(m.phone) + '</div></td>' +
          '<td>' + (m.active ? '<span class="pill green">' + esc(prettyKey(m.plan)) + '</span>' : '<span class="pill red">Not active</span>') + '</td>' +
          '<td>' + (m.active && m.start ? day(m.start) : '-') + '</td><td>' + (m.active ? day(m.expiry) : '-') + '</td><td>' + rs(m.paid) + '</td>' +
          '<td>' + (m.lastPurchase ? viaLabel(m.lastPurchase.via) + '<div class="sub">' + dt(m.lastPurchase.date) + '</div>' : '-') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ service areas
  var areaEdit = null;
  async function areasPage() {
    var d = await api('/api/admin/areas');
    var on = 0, cities = {};
    d.areas.forEach(function (a) { if (a.active) { on++; cities[a.city.toLowerCase()] = 1; } });
    var s = '<div class="cards">' + card('Areas in the list', d.areas.length, '') + card('Switched on', on, 'c-green') + card('Cities covered', Object.keys(cities).length, 'c-purple') + '</div>';
    var e = null;
    d.areas.forEach(function (a) { if (a.id === areaEdit) e = a; });
    s += '<div class="panel"><h2>' + (e ? 'Edit area' : 'Add an area') + '</h2><div class="form-grid">' +
      '<label>City<input id="aCity" maxlength="60" placeholder="Bengaluru" value="' + esc(e ? e.city : '') + '"></label>' +
      '<label>Area name<input id="aArea" maxlength="80" placeholder="Jayanagar" value="' + esc(e ? e.area : '') + '"></label>' +
      '<label class="wide">PIN codes (6 digits each, separated by commas)<input id="aPins" maxlength="400" placeholder="560011, 560041" value="' + esc(e ? e.pincodes : '') + '"></label></div>' +
      '<div class="actions" style="margin-top:12px"><button class="btn primary" data-act="aSave"' + (e ? ' data-id="' + e.id + '"' : '') + '>' + (e ? 'Save changes' : 'Add area') + '</button>' +
      (e ? '<button class="btn ghost" data-act="aCancel">Cancel</button>' : '') + '</div></div>';
    s += '<div class="panel"><h2>Service areas</h2>';
    if (!d.areas.length) s += '<div class="empty">No areas added yet. Add the first one above.</div>';
    else {
      s += '<div class="table-wrap"><table><thead><tr><th>City</th><th>Area</th><th>PIN codes</th><th>Status</th><th>Actions</th></tr></thead><tbody>' +
        d.areas.map(function (a) {
          return '<tr><td><strong>' + esc(a.city) + '</strong></td><td>' + esc(a.area) + '</td><td>' + esc(a.pincodes || '-') + '</td>' +
            '<td>' + (a.active ? '<span class="pill green">On</span>' : '<span class="pill red">Off</span>') + '</td>' +
            '<td><div class="actions"><button class="btn ghost small" data-act="aEdit" data-id="' + a.id + '">Edit</button>' +
            (a.active ? '<button class="btn ghost small" data-act="aActive" data-id="' + a.id + '" data-val="0">Switch off</button>'
              : '<button class="btn green small" data-act="aActive" data-id="' + a.id + '" data-val="1">Switch on</button>') +
            '<button class="btn red small" data-act="aDel" data-id="' + a.id + '">Delete</button></div></td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    s += '<div class="note" style="margin-top:12px">This list is shown in the Service Areas screen of the patient app (latest app version). A city shows as <strong>Live</strong> when at least one of its areas is switched on, and as <strong>Coming soon</strong> when all are off. ' +
      'The PIN check in the app says "available" only for PIN codes typed here, so add the PIN codes of every area you serve. While this list is empty, the app shows its built-in list.</div></div>';
    s += '<div class="panel"><h2>Where bookings come from</h2>';
    if (!d.demand.length) s += '<div class="empty">No hospitals yet.</div>';
    else {
      s += '<div class="table-wrap"><table style="min-width:0"><thead><tr><th>City</th><th>Hospitals in the app</th><th>Bookings</th><th>Completed</th></tr></thead><tbody>' +
        d.demand.map(function (x) { return '<tr><td><strong>' + esc(x.city) + '</strong></td><td>' + x.hospitals + '</td><td>' + x.bookings + '</td><td>' + x.completed + '</td></tr>'; }).join('') +
        '</tbody></table></div><p class="muted" style="margin:10px 0 0">Counted by the city of the hospital in each booking.</p>';
    }
    return s + '</div>';
  }


  // =================================================================== PART 4
  function hbars(items, fmt) {
    if (!items.length) return '<div class="empty">Nothing in this period.</div>';
    var max = 1, s = '';
    items.forEach(function (x) { max = Math.max(max, x.count); });
    items.forEach(function (x) {
      s += '<div class="hbar"><div>' + esc(x.label) + '</div><div class="track"><div class="fill" style="width:' + Math.round(100 * x.count / max) + '%"></div></div><div class="n">' + esc(fmt ? fmt(x.count) : x.count) + '</div></div>';
    });
    return s;
  }
  function starText(n) { return '<span class="stars" aria-label="' + n + ' out of 5 stars">' + '&#9733;'.repeat(n) + '<span class="off">' + '&#9733;'.repeat(5 - n) + '</span></span>'; }

  // ------------------------------------------------------------------ reviews
  var revStars = '', revSearch = '';
  async function reviewsPage() {
    var d = await api('/api/admin/reviews?stars=' + encodeURIComponent(revStars) + '&q=' + encodeURIComponent(revSearch));
    var t = d.summary;
    var s = '<div class="cards">' + card('Average rating', t.total ? t.average.toFixed(2) + ' / 5' : '-', 'c-green') + card('Reviews', t.total, '') +
      card('Low ratings (1 or 2 stars)', t.low, 'c-red') + card('With a written comment', t.withNote, 'c-blue') + '</div>';
    s += '<div class="grid-2"><div class="panel"><h2>Ratings given</h2>' + hbars(t.stars.map(function (x) { return { label: x.stars + ' star', count: x.count }; })) + '</div>' +
      '<div class="panel"><h2>Partners by rating (lowest first)</h2>';
    if (!d.partners.length) s += '<div class="empty">No rated visits yet.</div>';
    else {
      s += '<div class="table-wrap"><table style="min-width:0"><thead><tr><th>Partner</th><th>Average</th><th>Reviews</th><th>Low</th></tr></thead><tbody>' +
        d.partners.slice(0, 8).map(function (p) {
          return '<tr class="click" data-go="#partner/' + p.id + '"><td><strong>' + esc(p.name) + '</strong><div class="sub">' + esc(p.phone) + '</div></td><td>' + p.average.toFixed(2) + '</td><td>' + p.reviews + '</td><td>' + (p.low ? '<span class="pill red">' + p.low + '</span>' : '0') + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    s += '</div></div><div class="toolbar" style="margin-top:14px"><input id="rSearch" placeholder="Search booking ID, customer, partner or comment" value="' + esc(revSearch) + '">' +
      '<select id="rStars" aria-label="Filter by stars">' + opt('', 'All ratings', revStars) + opt('low', 'Low only (1-2 stars)', revStars) + opt('5', '5 stars', revStars) + opt('4', '4 stars', revStars) + opt('3', '3 stars', revStars) + opt('2', '2 stars', revStars) + opt('1', '1 star', revStars) + '</select>' +
      '<button class="btn ghost" data-act="rSearch">Search</button><span class="muted">' + d.reviews.length + ' shown</span></div><div class="panel">';
    if (!d.reviews.length) return s + '<div class="empty">No reviews found. A review appears after a customer rates a completed visit.</div></div>';
    s += '<div class="table-wrap"><table><thead><tr><th>Rating</th><th>Comment</th><th>Customer</th><th>Partner</th><th>Booking</th><th>When</th></tr></thead><tbody>' +
      d.reviews.map(function (r) {
        return '<tr class="click" data-go="#booking/' + r.bookingId + '"><td>' + starText(r.rating) + '</td><td>' + (r.note ? esc(r.note) : '<span class="muted">No comment</span>') + '</td>' +
          '<td>' + esc(r.familyName) + '<div class="sub">' + esc(r.familyPhone) + '</div></td><td>' + esc(r.partnerName || '-') + '</td>' +
          '<td>' + esc(r.code) + '<div class="sub">' + esc(r.hospitalName) + '</div></td><td>' + dt(r.at) + '</td></tr>';
      }).join('') + '</tbody></table></div><p class="muted" style="margin:10px 0 0">Reviews cannot be edited or removed here, so the ratings stay honest. For a low rating, open the booking and call the customer.</p>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ reports
  function isoDay(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  var repTo = isoDay(new Date()), repFrom = isoDay(new Date(Date.now() - 29 * 864e5));
  function dayChart(rows, key, label) {
    var max = 1, i, n = rows.length;
    for (i = 0; i < n; i++) max = Math.max(max, rows[i][key]);
    var W = 760, H = 210, left = 46, bottom = 28, top = 18, bw = (W - left - 10) / n, step = Math.ceil(n / 10);
    var s = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(label) + '">';
    for (i = 0; i <= 2; i++) {
      var gy = top + (H - top - bottom) * (i / 2);
      s += '<line class="grid" x1="' + left + '" x2="' + (W - 10) + '" y1="' + gy + '" y2="' + gy + '"/><text x="4" y="' + (gy + 4) + '">' + Math.round(max * (1 - i / 2)).toLocaleString('en-IN') + '</text>';
    }
    for (i = 0; i < n; i++) {
      var h = (H - top - bottom) * (rows[i][key] / max), x = left + i * bw + bw * 0.15, y = H - bottom - h;
      s += '<rect x="' + x + '" y="' + y + '" width="' + Math.max(bw * 0.7, 1) + '" height="' + Math.max(h, 1) + '" rx="' + Math.min(4, bw * 0.3) + '" fill="#17b3a3"><title>' + esc(day(rows[i].day + 'T00:00:00') + ': ' + rows[i][key].toLocaleString('en-IN')) + '</title></rect>';
      if (i % step === 0) s += '<text text-anchor="middle" x="' + (x + bw * 0.35) + '" y="' + (H - 9) + '">' + esc(new Date(rows[i].day + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })) + '</text>';
    }
    return s + '</svg>';
  }
  async function reportsPage() {
    var d = await api('/api/admin/reports?from=' + repFrom + '&to=' + repTo);
    var t = d.totals;
    var s = '<div class="toolbar"><label class="inline">From <input type="date" id="repFrom" value="' + esc(d.from) + '" max="' + isoDay(new Date()) + '"></label>' +
      '<label class="inline">To <input type="date" id="repTo" value="' + esc(d.to) + '" max="' + isoDay(new Date()) + '"></label>' +
      '<button class="btn primary" data-act="repGo">Show report</button>' +
      '<button class="btn ghost" data-act="repQuick" data-val="7">Last 7 days</button><button class="btn ghost" data-act="repQuick" data-val="30">Last 30 days</button><button class="btn ghost" data-act="repQuick" data-val="90">Last 90 days</button>' +
      '<div class="spacer"></div><button class="btn ghost" data-act="repExport">Download bookings (Excel CSV)</button></div>';
    s += '<div class="cards">' + card('Bookings made', t.bookings, '') + card('Completed', t.completed, 'c-green') + card('Cancelled / no-show', t.cancelled, 'c-red') +
      card('Money collected', rs(t.collected), 'c-green') + card('Refunded', rs(t.refunded), 'c-orange') + card('Partner earnings', rs(t.partnerEarnings), 'c-purple') +
      card('SathiCare share', rs(t.platformShare), 'c-blue') + card('New customers', t.newCustomers, '') + card('New partners', t.newPartners, '') +
      card('Average rating', t.rating ? t.rating.toFixed(2) + ' / 5' : '-', 'c-green') + '</div>';
    s += '<div class="grid-2"><div class="panel"><h2>Bookings per day</h2>' + dayChart(d.days, 'count', 'Bookings per day') + '</div>' +
      '<div class="panel"><h2>Money collected per day (Rs)</h2>' + dayChart(d.days, 'collected', 'Money collected per day') + '</div></div>';
    s += '<div class="grid-2"><div class="panel"><h2>Bookings by status</h2>' + hbars(d.byStatus.map(function (x) { return { label: (STATUS[x.status] || [x.status])[0], count: x.count }; })) + '</div>' +
      '<div class="panel"><h2>Bookings by service</h2>' + hbars(d.byService.map(function (x) { return { label: x.name, count: x.count }; })) + '</div></div>';
    s += '<div class="grid-2"><div class="panel"><h2>Top hospitals</h2>' + hbars(d.byHospital.map(function (x) { return { label: x.name + ', ' + x.city, count: x.count }; })) + '</div><div class="panel"><h2>Top partners</h2>';
    if (!d.topPartners.length) s += '<div class="empty">No partner visits in this period.</div>';
    else {
      s += '<div class="table-wrap"><table style="min-width:0"><thead><tr><th>Partner</th><th>Visits</th><th>Completed</th><th>Earned</th><th>Rating</th></tr></thead><tbody>' +
        d.topPartners.map(function (p) { return '<tr class="click" data-go="#partner/' + p.id + '"><td><strong>' + esc(p.name) + '</strong></td><td>' + p.visits + '</td><td>' + p.completed + '</td><td>' + rs(p.earned) + '</td><td>' + (p.rating ? p.rating.toFixed(2) : '-') + '</td></tr>'; }).join('') +
        '</tbody></table></div>';
    }
    s += '</div></div><p class="muted" style="margin-top:12px">Bookings are counted by the day they were made (India time). Money is counted by the day it was paid. Partner earnings and SathiCare share are worked out from completed visits.</p>';
    return s;
  }
  var SVC = { hospitalCompanion: 'Full Hospital Visit', pickupDrop: 'Pickup & Drop Only', hospitalWait: 'Hospital Assistance Only' };
  function csvCell(v) {
    var x = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(x) && !/^\+\d+$/.test(x)) x = "'" + x;
    return '"' + x.replace(/"/g, '""') + '"';
  }
  async function exportReport() {
    var d = await api('/api/admin/reports/export?from=' + repFrom + '&to=' + repTo);
    if (!d.rows.length) return toast('There are no bookings in this period.', true);
    var head = ['Booking ID', 'Booked on', 'Appointment', 'Status', 'Service', 'Amount', 'Advance', 'Payment', 'Rating', 'Customer', 'Customer mobile', 'Patient', 'Hospital', 'City', 'Partner'];
    var lines = [head.map(csvCell).join(',')];
    d.rows.forEach(function (r) {
      lines.push([r.code, dt(r.created_at), dt(r.appointment_time), (STATUS[r.status] || [r.status])[0], SVC[r.service_type] || r.service_type, r.amount, r.advance_amount, (PAY[r.payment_status] || [r.payment_status])[0], r.rating,
        r.customer, r.customer_phone, r.patient, r.hospital, r.city, r.partner].map(csvCell).join(','));
    });
    var url = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url; a.download = 'sathicare-bookings-' + d.from + '-to-' + d.to + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    toast(d.rows.length + ' booking(s) downloaded.');
  }

  // ------------------------------------------------------------------ support
  var supStatus = 'open', supSearch = '', supOpen = null, supNew = false;
  var TSTATUS = { open: ['Open', 'red'], in_progress: ['In progress', 'orange'], closed: ['Closed', 'green'] };
  async function supportPage() {
    var d = await api('/api/admin/support?status=' + supStatus + '&q=' + encodeURIComponent(supSearch));
    var t = d.summary;
    var s = '<div class="cards">' + card('Open', t.open, 'c-red') + card('In progress', t.inProgress, 'c-orange') + card('Urgent', t.urgent, 'c-red') + card('Closed', t.closed, 'c-green') +
      card('Help requests from the apps', t.appRequests, 'c-blue', '#emergency') + '</div>';
    if (supNew) {
      s += '<div class="panel"><h2>New ticket</h2><div class="form-grid">' +
        '<label>Mobile number of the caller<input id="tPhone" inputmode="numeric" maxlength="10" placeholder="10 digit number"></label>' +
        '<label>Name (optional)<input id="tName" maxlength="100"></label>' +
        '<label>About<select id="tCat">' + d.categories.map(function (c) { return opt(c, prettyKey(c), 'booking'); }).join('') + '</select></label>' +
        '<label>How urgent<select id="tPri">' + opt('normal', 'Normal', 'normal') + opt('urgent', 'Urgent', 'normal') + '</select></label>' +
        '<label class="wide">Problem in one line<input id="tSubject" maxlength="200"></label>' +
        '<label class="wide">Details (optional)<textarea id="tNote" rows="3" maxlength="1000"></textarea></label></div>' +
        '<div class="actions" style="margin-top:12px"><button class="btn primary" data-act="tSave">Save ticket</button><button class="btn ghost" data-act="tNewOff">Cancel</button></div></div>';
    }
    s += '<div class="toolbar" style="margin-top:14px"><input id="tSearch" placeholder="Search name, mobile, problem or ticket number" value="' + esc(supSearch) + '">' +
      '<select id="tStatus" aria-label="Ticket status">' + opt('open', 'Open and in progress', supStatus) + opt('closed', 'Closed', supStatus) + opt('all', 'All tickets', supStatus) + '</select>' +
      '<button class="btn ghost" data-act="tSearch">Search</button><div class="spacer"></div>' + (supNew ? '' : '<button class="btn primary" data-act="tNew">+ New ticket</button>') + '</div>';
    if (!d.tickets.length) return s + '<div class="panel"><div class="empty">No tickets here. When a customer or partner calls or messages with a problem, click "+ New ticket" to record it.</div></div>';
    d.tickets.forEach(function (k) {
      var x = TSTATUS[k.status] || [k.status, ''], open = supOpen === k.id;
      s += '<div class="panel ticket"><div class="head-row" style="margin-bottom:6px"><strong>T' + k.number + '</strong><span class="pill ' + x[1] + '">' + esc(x[0]) + '</span>' +
        (k.priority === 'urgent' ? '<span class="pill red">Urgent</span>' : '') + '<span class="pill">' + esc(prettyKey(k.category)) + '</span><div class="spacer"></div><span class="muted">' + dt(k.createdAt) + '</span></div>' +
        '<div><strong>' + esc(k.subject) + '</strong></div><div class="sub muted">' + esc(k.name) + ' - ' + esc(k.phone) +
        (k.userId && k.userRole === 'family' ? ' - <a href="#family/' + k.userId + '">open customer</a>' : '') + (k.userId && k.userRole === 'attendant' ? ' - <a href="#partner/' + k.userId + '">open partner</a>' : '') +
        (k.userId ? '' : ' - not a registered number') + '</div>';
      if (k.notes.length) s += '<ul class="notes">' + (open ? k.notes : k.notes.slice(-1)).map(function (n) { return '<li><span class="muted">' + esc(n.by) + ', ' + dt(n.at) + ':</span> ' + esc(n.text) + '</li>'; }).join('') + '</ul>';
      s += '<div class="actions" style="margin-top:10px">';
      if (open) {
        s += '<input id="tAdd" placeholder="Write what was done or said" style="max-width:420px" aria-label="Note"><button class="btn ghost small" data-act="tNote" data-id="' + k.id + '">Add note</button>';
        if (k.status === 'open') s += '<button class="btn ghost small" data-act="tSet" data-id="' + k.id + '" data-val="in_progress">Mark in progress</button>';
        if (k.status !== 'closed') s += '<button class="btn green small" data-act="tSet" data-id="' + k.id + '" data-val="closed">Close ticket</button>';
        else s += '<button class="btn ghost small" data-act="tSet" data-id="' + k.id + '" data-val="open">Open again</button>';
        s += '<button class="btn ghost small" data-act="tPri" data-id="' + k.id + '" data-val="' + (k.priority === 'urgent' ? 'normal' : 'urgent') + '">' + (k.priority === 'urgent' ? 'Not urgent' : 'Mark urgent') + '</button>' +
          '<button class="btn ghost small" data-act="tOpen" data-id="">Hide</button>';
      } else {
        s += '<button class="btn ghost small" data-act="tOpen" data-id="' + k.id + '">Open ticket' + (k.notes.length > 1 ? ' (' + k.notes.length + ' notes)' : '') + '</button>';
      }
      s += '</div></div>';
    });
    return s;
  }

  // ------------------------------------------------------------------ notifications (announcements)
  var AUD = { all: 'Everyone', customers: 'Customers only', partners: 'Partners only' };
  async function notificationsPage() {
    var d = await api('/api/admin/announcements');
    var s = '<div class="cards">' + card('Customers', d.reach.customers, '') + card('Partners', d.reach.partners, 'c-blue') + card('Phones ready for push', d.reach.pushReady, 'c-orange') + card('Announcements saved', d.announcements.length, 'c-green') + '</div>';
    s += '<div class="note" style="margin-top:14px"><strong>Phones do not receive these yet.</strong> Sending a notification to a phone needs Firebase push to be set up in both apps, which is not done. Until then, this page keeps your announcements ready, with who they are for.</div>';
    s += '<div class="panel"><h2>Write an announcement</h2><div class="form-grid">' +
      '<label>Title<input id="nTitle" maxlength="80" placeholder="Service timing change"></label>' +
      '<label>For<select id="nAud">' + opt('all', AUD.all, 'all') + opt('customers', AUD.customers, 'all') + opt('partners', AUD.partners, 'all') + '</select></label>' +
      '<label class="wide">Message<textarea id="nBody" rows="3" maxlength="500" placeholder="Write the message here"></textarea></label></div>' +
      '<div class="actions" style="margin-top:12px"><button class="btn primary" data-act="nSave">Save announcement</button></div></div>';
    s += '<div class="panel"><h2>Saved announcements</h2>';
    if (!d.announcements.length) return s + '<div class="empty">No announcements yet.</div></div>';
    s += '<div class="table-wrap"><table><thead><tr><th>Announcement</th><th>For</th><th>Written by</th><th>When</th><th>Delivery</th><th>Action</th></tr></thead><tbody>' +
      d.announcements.map(function (a) {
        return '<tr><td><strong>' + esc(a.title) + '</strong><div class="sub">' + esc(a.body) + '</div></td><td>' + esc(AUD[a.audience] || a.audience) + '</td><td>' + esc(a.byName || '-') + '</td><td>' + dt(a.createdAt) + '</td>' +
          '<td><span class="pill orange">Not sent to phones</span></td><td><button class="btn red small" data-act="nDel" data-id="' + a.id + '">Delete</button></td></tr>';
      }).join('') + '</tbody></table></div>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ admins + activity log
  var ACTIONS = {
    block_account: 'Blocked an account', unblock_account: 'Unblocked an account', wallet_adjust: 'Changed a wallet', refund: 'Refunded a booking',
    payout_paid: 'Marked a payout paid', payout_failed: 'Marked a payout failed', partner_adjustment: 'Added a partner bonus or deduction',
    hospital_add: 'Added a hospital', hospital_edit: 'Changed a hospital', service_on: 'Switched a service on', service_off: 'Switched a service off',
    document_delete: 'Deleted a document', membership_grant: 'Gave a membership', membership_extend: 'Added membership days', membership_cancel: 'Cancelled a membership',
    area_add: 'Added a service area', area_edit: 'Changed a service area', area_delete: 'Deleted a service area', report_export: 'Downloaded a report',
    announcement_add: 'Saved an announcement', announcement_delete: 'Deleted an announcement', admin_add: 'Added an admin', admin_remove: 'Removed an admin',
    admin_restore: 'Gave admin access back', admin_role: 'Changed an admin role', settings_business: 'Changed business details', prices_change: 'Changed prices'
  };
  function auditDetail(x) {
    var d = x.details || {}, out = [];
    if (x.action === 'prices_change') return Object.keys(d).map(function (k) { return prettyKey(k) + ': Rs ' + d[k]; }).join(' | ');
    ['name', 'title', 'code', 'city', 'area', 'plan', 'kind', 'role', 'from', 'to'].forEach(function (k) { if (d[k] != null && d[k] !== '') out.push(prettyKey(k) + ': ' + d[k]); });
    if (d.amount != null) out.push('Amount: ' + rs(d.amount));
    if (d.days != null) out.push('Days: ' + d.days);
    if (d.reason || d.note) out.push('Reason: ' + (d.reason || d.note));
    return out.join(' | ');
  }
  async function rolesPage() {
    var r = await Promise.all([api('/api/admin/admins'), api('/api/admin/audit?limit=100')]);
    var d = r[0], log = r[1].log, active = 0;
    d.admins.forEach(function (a) { if (a.active) active++; });
    var s = '<div class="cards">' + card('Admins with access', active, 'c-green') + card('Access removed', d.admins.length - active, 'c-red') + card('Actions recorded', log.length >= 100 ? '100+' : log.length, 'c-blue') + '</div>';
    var roleName = {};
    d.roles.forEach(function (r) { roleName[r.key] = r.label; });
    var roleSelect = function (id, current, attrs) {
      return '<select ' + attrs + ' aria-label="Role">' + d.roles.map(function (r) { return opt(r.key, r.label, current); }).join('') + '</select>';
    };
    s += '<div class="panel"><h2>Admins</h2><div class="table-wrap"><table><thead><tr><th>Admin</th><th>Role</th><th>Added</th><th>Last action</th><th>Actions</th><th>Access</th><th></th></tr></thead><tbody>' +
      d.admins.map(function (a) {
        return '<tr><td><strong>' + esc(a.name) + '</strong>' + (a.me ? ' <span class="pill teal">You</span>' : '') + '<div class="sub">' + esc(a.phone) + '</div></td>' +
          '<td>' + (a.me || !a.active ? esc(roleName[a.role] || a.role) : roleSelect('', a.role, 'data-role-for="' + a.uid + '"')) + '</td><td>' + day(a.createdAt) + '</td>' +
          '<td>' + (a.lastAction ? dt(a.lastAction) : '-') + '</td><td>' + a.actions + '</td><td>' + (a.active ? '<span class="pill green">Active</span>' : '<span class="pill red">Removed</span>') + '</td>' +
          '<td>' + (a.me ? '' : (a.active ? '<button class="btn red small" data-act="admAccess" data-id="' + a.uid + '" data-val="0">Remove access</button>'
            : '<button class="btn green small" data-act="admAccess" data-id="' + a.uid + '" data-val="1">Give access back</button>')) + '</td></tr>';
      }).join('') + '</tbody></table></div>' +
      '<p class="muted" style="margin:8px 0 0">To change a role, choose it in the Role column. You cannot change your own role, so there is always one Owner.</p>' +
      '<h2 style="margin-top:16px">Add an admin</h2><div class="actions"><input id="admName" placeholder="Full name" maxlength="100" style="max-width:220px" aria-label="Admin name">' +
      '<input id="admPhone" inputmode="numeric" maxlength="10" placeholder="10 digit mobile number" style="max-width:200px" aria-label="Admin mobile number">' +
      roleSelect('admRole', 'support', 'id="admRole" style="max-width:220px"') +
      '<button class="btn primary" data-act="admAdd">Add admin</button></div>' +
      '<p class="muted" style="margin:8px 0 0">Use a mobile number that is not already a customer or partner account.</p></div>';
    s += '<div class="panel"><h2>What each role can do</h2><div class="table-wrap"><table style="min-width:0"><thead><tr><th>Role</th><th>What it can do</th></tr></thead><tbody>' +
      d.roles.map(function (r) { return '<tr><td><strong>' + esc(r.label) + '</strong></td><td>' + esc(r.about) + '</td></tr>'; }).join('') +
      '</tbody></table></div><div class="note" style="margin-top:12px">Only an <strong>Owner</strong> can add or remove admins, change settings, block accounts, delete documents and switch services on or off. ' +
      'Each admin sees only the sections of their role, and the server refuses anything outside it. Give each person the smallest role that lets them do their job.</div></div>';
    s += '<div class="panel"><h2>Activity log (latest 100)</h2>';
    if (!log.length) return s + '<div class="empty">No admin actions recorded yet.</div></div>';
    s += '<div class="table-wrap"><table><thead><tr><th>When</th><th>Admin</th><th>What was done</th><th>Details</th></tr></thead><tbody>' +
      log.map(function (x) { return '<tr><td>' + dt(x.at) + '</td><td>' + esc(x.adminName) + '</td><td>' + esc(ACTIONS[x.action] || prettyKey(x.action)) + '</td><td class="sub">' + esc(auditDetail(x)) + '</td></tr>'; }).join('') +
      '</tbody></table></div><p class="muted" style="margin:10px 0 0">This log cannot be edited. It records money changes, account blocks, deletions and admin changes.</p>';
    return s + '</div>';
  }

  // ------------------------------------------------------------------ settings
  function okPill(ok, yes, no) { return ok ? '<span class="pill green">' + esc(yes) + '</span>' : '<span class="pill orange">' + esc(no) + '</span>'; }
  async function settingsPage() {
    var d = await api('/api/admin/settings');
    var b = d.business, y = d.system;
    var s = '<div class="panel"><h2>Business details</h2><div class="form-grid">' +
      '<label>Company name<input id="sCompany" maxlength="80" value="' + esc(b.companyName) + '"></label>' +
      '<label>Support phone<input id="sPhone" maxlength="20" value="' + esc(b.supportPhone) + '"></label>' +
      '<label>Support email<input id="sEmail" maxlength="120" value="' + esc(b.supportEmail) + '"></label>' +
      '<label>Support hours<input id="sHours" maxlength="80" placeholder="9 AM to 8 PM, all days" value="' + esc(b.supportHours) + '"></label>' +
      '<label>Emergency phone<input id="sEmergency" maxlength="20" value="' + esc(b.emergencyPhone) + '"></label>' +
      '<label class="wide">Office address<input id="sAddress" maxlength="300" value="' + esc(b.officeAddress) + '"></label></div>' +
      '<div class="actions" style="margin-top:12px"><button class="btn primary" data-act="sSave">Save details</button>' + (d.businessUpdatedAt ? '<span class="muted">Last saved ' + dt(d.businessUpdatedAt) + '</span>' : '') + '</div>' +
      '<p class="muted" style="margin:10px 0 0">The support phone and email are shown in the patient app (Help &amp; Support, WhatsApp Support and the Emergency screen) from the latest app version. Type the phone with the country code, like +919876543210. WhatsApp uses the same number.</p></div>';
    s += '<div class="panel"><h2>System status</h2><dl class="kv">' +
      '<dt>Server mode</dt><dd>' + okPill(y.mode === 'production', 'Live (production)', 'Test mode: ' + y.mode) + '</dd>' +
      '<dt>Web address</dt><dd>' + esc(y.publicUrl) + ' ' + okPill(y.https, 'Secure (HTTPS)', 'Not secure (HTTP)') + '</dd>' +
      '<dt>Login OTP</dt><dd>' + (y.otpMode === 'sms' ? '<span class="pill green">Real SMS</span>' : (y.otpIsDefault ? '<span class="pill red">Fixed code 123456</span> Anyone can log in as any number, including admin. Change it before sharing the app.'
        : '<span class="pill orange">One fixed code for everyone</span> Fine for testing. Real customers need SMS OTP.')) + '</dd>' +
      '<dt>Online payments</dt><dd>' + (y.paymentsLive ? (y.paymentsTestKey ? '<span class="pill orange">Razorpay test keys</span> No real money moves.' : '<span class="pill green">Razorpay live</span>')
        : '<span class="pill orange">Demo mode</span> Razorpay keys are not set, so payments are pretend.') + '</dd>' +
      '<dt>Phone notifications</dt><dd><span class="pill orange">Not set up</span> Firebase push is not connected.</dd>' +
      '<dt>Service prices</dt><dd>Full Hospital Visit ' + rs(y.prices.hospitalCompanion) + ', Pickup &amp; Drop ' + rs(y.prices.pickupDrop) + ', Hospital Assistance ' + rs(y.prices.hospitalWait) + '</dd>' +
      '<dt>Advance at booking</dt><dd>' + y.advancePercent + '%</dd><dt>Partner share</dt><dd>' + y.partnerSharePercent + '%</dd></dl>' +
      '<p class="muted" style="margin:10px 0 0">These are set on the server (Coolify environment variables and server code) and cannot be changed from this page.</p></div>';
    return s;
  }

  // ------------------------------------------------------------------ actions (event delegation)
  view.addEventListener('click', async function (ev) {
    var btn = ev.target.closest('[data-act]');
    if (btn) {
      ev.preventDefault();
      ev.stopPropagation();
      var act = btn.getAttribute('data-act'), id = btn.getAttribute('data-id'), val = btn.getAttribute('data-val');
      try {
        if (act === 'pSearch') { partnerSearch = $('pSearch').value.trim(); partnerFilter = $('pFilter').value; return route(); }
        if (act === 'bSearch') { bookingSearch = $('bSearch').value.trim(); bookingFilter = $('bFilter').value; return route(); }
        if (act === 'toggleAdd') { $('addPartner').classList.toggle('hidden'); return; }
        if (act === 'fSearch') { familySearch = $('fSearch').value.trim(); familyFilter = $('fFilter').value; return route(); }
        if (act === 'wSearch') { walletSearch = $('wSearch').value.trim(); return route(); }
        if (act === 'paySearch') { paySearch = $('paySearch').value.trim(); payKind = $('payKind').value; payStatus = $('payStatus').value; return route(); }
        if (act === 'payTab') { payTab = val; return route(); }
        if (act === 'hSearch') { hospSearch = $('hSearch').value.trim(); hospFilter = $('hFilter').value; return route(); }
        if (act === 'hNew') { hospEdit = 'new'; return route(); }
        if (act === 'hEdit') { hospEdit = id; await route(); window.scrollTo(0, 0); return; }
        if (act === 'hCancel') { hospEdit = null; return route(); }
        if (act === 'dSearch') { docSearch = $('dSearch').value.trim(); docCat = $('dCat').value; return route(); }
        if (act === 'mSearch') { memSearch = $('mSearch').value.trim(); memFilter = $('mFilter').value; return route(); }
        if (act === 'aEdit') { areaEdit = id; await route(); window.scrollTo(0, 0); return; }
        if (act === 'aCancel') { areaEdit = null; return route(); }
        if (act === 'rSearch') { revSearch = $('rSearch').value.trim(); revStars = $('rStars').value; return route(); }
        if (act === 'repGo') {
          if (!$('repFrom').value || !$('repTo').value) return toast('Choose both dates.', true);
          repFrom = $('repFrom').value; repTo = $('repTo').value; return route();
        }
        if (act === 'repQuick') { repTo = isoDay(new Date()); repFrom = isoDay(new Date(Date.now() - (Number(val) - 1) * 864e5)); return route(); }
        if (act === 'repExport') { btn.disabled = true; try { await exportReport(); } finally { btn.disabled = false; } return; }
        if (act === 'tSearch') { supSearch = $('tSearch').value.trim(); supStatus = $('tStatus').value; return route(); }
        if (act === 'tNew') { supNew = true; await route(); window.scrollTo(0, 0); return; }
        if (act === 'tNewOff') { supNew = false; return route(); }
        if (act === 'tOpen') { supOpen = id || null; return route(); }
        btn.disabled = true;
        if (act === 'addPartner') {
          var ph = $('apPhone').value.replace(/\D/g, ''), nm = $('apName').value.trim();
          if (nm.length < 2 || ph.length !== 10) { btn.disabled = false; return toast('Enter the name and a 10 digit mobile number.', true); }
          var body = { name: nm, phone: '+91' + ph };
          if ($('apVehicle').value.trim()) body.vehicle = $('apVehicle').value.trim();
          await api('/api/admin/attendants', { method: 'POST', body: body });
          toast('Partner added.');
        } else if (act === 'approve') {
          if (val === '0' && !window.confirm('Remove approval for this partner? They will be set offline.')) { btn.disabled = false; return; }
          await api('/api/admin/partners/' + id + '/approve', { method: 'POST', body: { approved: val === '1' } });
          toast(val === '1' ? 'Partner approved.' : 'Approval removed.');
        } else if (act === 'verify') {
          await api('/api/admin/bookings/' + id + '/verify', { method: 'POST' });
          toast('Booking call-back recorded.');
        } else if (act === 'assign') {
          var pid = $(btn.getAttribute('data-sel')).value;
          if (!pid) { btn.disabled = false; return toast('Choose a partner first.', true); }
          await api('/api/admin/bookings/' + id + '/assign', { method: 'POST', body: { attendantId: pid } });
          toast('Partner assigned.');
        } else if (act === 'unassign') {
          await api('/api/admin/bookings/' + id + '/unassign', { method: 'POST' });
          toast('Partner removed. Booking is open again.');
        } else if (act === 'block') {
          if (val === '1' && !window.confirm('Block this account? They will not be able to log in.')) { btn.disabled = false; return; }
          await api('/api/admin/users/' + id + '/block', { method: 'POST', body: { blocked: val === '1' } });
          toast(val === '1' ? 'Account blocked.' : 'Account unblocked.');
        } else if (act === 'wallet') {
          var wa = parseInt($('wAmt').value, 10), wn = $('wNote').value.trim();
          if (!(wa > 0) || wn.length < 3) { btn.disabled = false; return toast('Enter an amount and a reason.', true); }
          if (!window.confirm((val === '1' ? 'Add Rs ' : 'Deduct Rs ') + wa + (val === '1' ? ' to' : ' from') + ' this wallet?')) { btn.disabled = false; return; }
          await api('/api/admin/users/' + id + '/wallet/adjust', { method: 'POST', body: { amount: wa * Number(val), note: wn } });
          toast('Wallet updated.');
        } else if (act === 'refund') {
          var ra = parseInt($('refundAmt').value, 10), rn = $('refundNote').value.trim();
          if (!(ra > 0)) { btn.disabled = false; return toast('Enter the refund amount.', true); }
          if (!window.confirm('Refund Rs ' + ra + ' to the customer wallet? This cannot be undone here.')) { btn.disabled = false; return; }
          var rb = { amount: ra };
          if (rn) rb.note = rn;
          await api('/api/admin/bookings/' + id + '/refund', { method: 'POST', body: rb });
          toast('Refund added to the customer wallet.');
        } else if (act === 'payout') {
          if (!window.confirm(val === 'paid' ? 'Confirm you have already sent this money to the partner?' : 'Mark this payout as failed?')) { btn.disabled = false; return; }
          await api('/api/admin/payouts/' + id, { method: 'POST', body: { status: val } });
          toast('Payout updated.');
        } else if (act === 'adjust') {
          var aa = parseInt($('adjAmt').value, 10), ar = $('adjReason').value.trim();
          if (!(aa > 0) || ar.length < 3) { btn.disabled = false; return toast('Enter an amount and a reason.', true); }
          await api('/api/admin/partners/' + id + '/adjustments', { method: 'POST', body: { kind: $('adjKind').value, amount: aa, reason: ar } });
          toast('Saved. The partner will see it under Earnings.');
        } else if (act === 'incident') {
          var note = window.prompt(val === 'resolved' ? 'What was done? (optional note)' : 'Add a note (optional)', '');
          if (note === null) { btn.disabled = false; return; }
          var ib = { status: val };
          if (note.trim()) ib.note = note.trim();
          await api('/api/admin/incidents/' + id, { method: 'POST', body: ib });
          toast('Alert updated.');
        } else if (act === 'hSave') {
          var hb = { name: $('hName').value.trim(), city: $('hCity').value.trim(), address: $('hAddress').value.trim(), partnered: $('hPartnered').checked, contact: $('hContact').value.trim() || null };
          var loc = $('hLoc').value.split(',');
          hb.lat = parseFloat(loc[0]); hb.lng = parseFloat(loc[1]);
          if (hb.name.length < 2 || hb.city.length < 2 || hb.address.length < 3) { btn.disabled = false; return toast('Enter the hospital name, city and address.', true); }
          if (loc.length !== 2 || !(hb.lat >= -90 && hb.lat <= 90) || !(hb.lng >= -180 && hb.lng <= 180)) { btn.disabled = false; return toast('Enter the location as two numbers, like 12.9716, 77.5946', true); }
          if (id) await api('/api/admin/hospitals/' + id, { method: 'PATCH', body: hb });
          else await api('/api/admin/hospitals', { method: 'POST', body: hb });
          hospEdit = null;
          toast(id ? 'Hospital updated.' : 'Hospital added. Customers can choose it now.');
        } else if (act === 'hActive') {
          if (val === '0' && !window.confirm('Hide this hospital? Customers will not be able to choose it for new bookings.')) { btn.disabled = false; return; }
          await api('/api/admin/hospitals/' + id, { method: 'PATCH', body: { active: val === '1' } });
          toast(val === '1' ? 'Hospital is shown in the app again.' : 'Hospital hidden.');
        } else if (act === 'priceSave') {
          var pb = { items: {}, travelCharge: 0, handlingCharge: 0 }, bad = false;
          var num = function (v) { var t = String(v).trim(); if (!/^\d{1,6}$/.test(t)) { bad = true; return 0; } return parseInt(t, 10); };
          Array.prototype.forEach.call(document.querySelectorAll('input[data-price]'), function (el) { pb.items[el.getAttribute('data-price')] = num(el.value); });
          pb.travelCharge = num($('pTravel').value); pb.handlingCharge = num($('pHandling').value);
          if (bad) { btn.disabled = false; return toast('Each price must be a whole number of rupees, like 1500.', true); }
          if (!window.confirm('Save these prices? New bookings will use them at once.')) { btn.disabled = false; return; }
          await api('/api/admin/prices', { method: 'POST', body: pb });
          toast('Prices saved.');
        } else if (act === 'svc') {
          if (val === '0' && !window.confirm('Switch this service off? Customers will not be able to book it until you switch it on again.')) { btn.disabled = false; return; }
          await api('/api/admin/services/' + id, { method: 'POST', body: { enabled: val === '1' } });
          toast(val === '1' ? 'Service switched on.' : 'Service switched off.');
        } else if (act === 'docDel') {
          var why = window.prompt('Why are you deleting this document? It will also disappear from the customer app and cannot be brought back.', '');
          if (why === null) { btn.disabled = false; return; }
          if (why.trim().length < 3) { btn.disabled = false; return toast('Type a reason to delete.', true); }
          await api('/api/admin/documents/' + id, { method: 'DELETE', body: { reason: why.trim() } });
          toast('Document deleted.');
        } else if (act === 'member') {
          var mr = $('mReason').value.trim(), mb;
          if (mr.length < 3) { btn.disabled = false; return toast('Type a reason first.', true); }
          if (val === 'extend') {
            var md = parseInt($('mDays').value, 10);
            if (!(md >= 1 && md <= 365)) { btn.disabled = false; return toast('Enter the number of days (1 to 365).', true); }
            mb = { action: 'extend', days: md, reason: mr };
          } else if (val === 'cancel') {
            if (!window.confirm('Cancel this membership now? The customer loses the discount immediately.')) { btn.disabled = false; return; }
            mb = { action: 'cancel', reason: mr };
          } else {
            if (!window.confirm('Give this customer a free ' + val + ' membership?')) { btn.disabled = false; return; }
            mb = { action: 'grant', plan: val, reason: mr };
          }
          await api('/api/admin/users/' + id + '/membership', { method: 'POST', body: mb });
          toast('Membership updated.');
        } else if (act === 'aSave') {
          var ab = { city: $('aCity').value.trim(), area: $('aArea').value.trim(), pincodes: $('aPins').value.trim() };
          if (ab.city.length < 2 || ab.area.length < 2) { btn.disabled = false; return toast('Enter the city and the area name.', true); }
          if (id) await api('/api/admin/areas/' + id, { method: 'PATCH', body: ab });
          else await api('/api/admin/areas', { method: 'POST', body: ab });
          areaEdit = null;
          toast(id ? 'Area updated.' : 'Area added.');
        } else if (act === 'aActive') {
          await api('/api/admin/areas/' + id, { method: 'PATCH', body: { active: val === '1' } });
          toast(val === '1' ? 'Area switched on.' : 'Area switched off.');
        } else if (act === 'aDel') {
          if (!window.confirm('Delete this area from the list?')) { btn.disabled = false; return; }
          await api('/api/admin/areas/' + id, { method: 'DELETE' });
          if (areaEdit === id) areaEdit = null;
          toast('Area deleted.');
        } else if (act === 'tSave') {
          var tp = $('tPhone').value.replace(/\D/g, ''), tsub = $('tSubject').value.trim();
          if (tp.length !== 10 || tsub.length < 3) { btn.disabled = false; return toast('Enter a 10 digit mobile number and the problem.', true); }
          var tb = { phone: '+91' + tp, category: $('tCat').value, priority: $('tPri').value, subject: tsub };
          if ($('tName').value.trim()) tb.name = $('tName').value.trim();
          if ($('tNote').value.trim()) tb.note = $('tNote').value.trim();
          await api('/api/admin/support', { method: 'POST', body: tb });
          supNew = false;
          toast('Ticket saved.');
        } else if (act === 'tNote') {
          var tn = $('tAdd').value.trim();
          if (!tn) { btn.disabled = false; return toast('Write the note first.', true); }
          await api('/api/admin/support/' + id, { method: 'POST', body: { note: tn } });
          toast('Note added.');
        } else if (act === 'tSet') {
          var sb = { status: val }, extra = $('tAdd') ? $('tAdd').value.trim() : '';
          if (extra) sb.note = extra;
          await api('/api/admin/support/' + id, { method: 'POST', body: sb });
          toast('Ticket updated.');
        } else if (act === 'tPri') {
          await api('/api/admin/support/' + id, { method: 'POST', body: { priority: val } });
          toast('Ticket updated.');
        } else if (act === 'nSave') {
          var nt = $('nTitle').value.trim(), nb = $('nBody').value.trim();
          if (nt.length < 3 || nb.length < 3) { btn.disabled = false; return toast('Write a title and a message.', true); }
          await api('/api/admin/announcements', { method: 'POST', body: { title: nt, body: nb, audience: $('nAud').value } });
          toast('Announcement saved. It is not sent to phones yet.');
        } else if (act === 'nDel') {
          if (!window.confirm('Delete this announcement?')) { btn.disabled = false; return; }
          await api('/api/admin/announcements/' + id, { method: 'DELETE' });
          toast('Announcement deleted.');
        } else if (act === 'admAdd') {
          var an = $('admName').value.trim(), ap = $('admPhone').value.replace(/\D/g, '');
          if (an.length < 2 || ap.length !== 10) { btn.disabled = false; return toast('Enter the name and a 10 digit mobile number.', true); }
          var ar = $('admRole').value, arName = $('admRole').options[$('admRole').selectedIndex].text;
          if (!window.confirm('Add ' + an + ' (' + ap + ') as "' + arName + '"?' + (ar === 'super' ? ' An Owner can see all customer data, refund money and add or remove other admins.' : ''))) { btn.disabled = false; return; }
          await api('/api/admin/admins', { method: 'POST', body: { name: an, phone: '+91' + ap, role: ar } });
          toast('Admin added. They can log in with this mobile number.');
        } else if (act === 'admAccess') {
          if (!window.confirm(val === '1' ? 'Give this person admin access again, with the same role as before?' : 'Remove admin access for this person? They will be logged out at once.')) { btn.disabled = false; return; }
          await api('/api/admin/admins/' + id + '/access', { method: 'POST', body: { active: val === '1' } });
          toast(val === '1' ? 'Access given back.' : 'Access removed.');
        } else if (act === 'sSave') {
          var sp = $('sPhone').value.trim();
          if (sp && !/^\+?\d[\d\s-]{6,18}$/.test(sp)) { btn.disabled = false; return toast('Type the support phone as a number with country code, like +919876543210.', true); }
          var se = $('sEmail').value.trim();
          if (se && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(se)) { btn.disabled = false; return toast('The support email does not look right.', true); }
          await api('/api/admin/settings/business', { method: 'POST', body: { companyName: $('sCompany').value.trim(), supportPhone: $('sPhone').value.trim(), supportEmail: $('sEmail').value.trim(),
            supportHours: $('sHours').value.trim(), officeAddress: $('sAddress').value.trim(), emergencyPhone: $('sEmergency').value.trim() } });
          toast('Business details saved.');
        } else if (act === 'status') {
          var label = val === 'cancelled' ? 'Cancel this booking?' : 'Mark this booking as no-show?';
          if (!window.confirm(label)) { btn.disabled = false; return; }
          await api('/api/admin/bookings/' + id + '/status', { method: 'POST', body: { status: val } });
          toast('Booking updated.');
        }
        route();
      } catch (e) {
        btn.disabled = false;
        toast(e.message, true);
      }
      return;
    }
    if (ev.target.closest('a, button, select, input')) return;
    var row = ev.target.closest('[data-go]');
    if (row) location.hash = row.getAttribute('data-go');
  });
  view.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Enter') return;
    if (ev.target.id === 'pSearch') { partnerSearch = ev.target.value.trim(); partnerFilter = $('pFilter').value; route(); }
    if (ev.target.id === 'bSearch') { bookingSearch = ev.target.value.trim(); bookingFilter = $('bFilter').value; route(); }
    if (ev.target.id === 'fSearch') { familySearch = ev.target.value.trim(); familyFilter = $('fFilter').value; route(); }
    if (ev.target.id === 'wSearch') { walletSearch = ev.target.value.trim(); route(); }
    if (ev.target.id === 'hSearch') { hospSearch = ev.target.value.trim(); hospFilter = $('hFilter').value; route(); }
    if (ev.target.id === 'rSearch') { revSearch = ev.target.value.trim(); revStars = $('rStars').value; route(); }
    if (ev.target.id === 'tSearch') { supSearch = ev.target.value.trim(); supStatus = $('tStatus').value; route(); }
    if (ev.target.id === 'dSearch') { docSearch = ev.target.value.trim(); docCat = $('dCat').value; route(); }
    if (ev.target.id === 'mSearch') { memSearch = ev.target.value.trim(); memFilter = $('mFilter').value; route(); }
    if (ev.target.id === 'paySearch') { paySearch = ev.target.value.trim(); payKind = $('payKind').value; payStatus = $('payStatus').value; route(); }
  });
  view.addEventListener('change', function (ev) {
    if (ev.target.id === 'pFilter') { partnerFilter = ev.target.value; partnerSearch = $('pSearch').value.trim(); route(); }
    if (ev.target.id === 'bFilter') { bookingFilter = ev.target.value; bookingSearch = $('bSearch').value.trim(); route(); }
    if (ev.target.id === 'fFilter') { familyFilter = ev.target.value; familySearch = $('fSearch').value.trim(); route(); }
    if (ev.target.id === 'payKind' || ev.target.id === 'payStatus') { payKind = $('payKind').value; payStatus = $('payStatus').value; paySearch = $('paySearch').value.trim(); route(); }
    if (ev.target.id === 'payoutStatus') { payoutStatus = ev.target.value; route(); }
    if (ev.target.id === 'iStatus') { incidentStatus = ev.target.value; route(); }
    if (ev.target.getAttribute && ev.target.getAttribute('data-role-for')) {
      var sel = ev.target, uid = sel.getAttribute('data-role-for'), label = sel.options[sel.selectedIndex].text;
      if (!window.confirm('Change this admin to "' + label + '"? It takes effect at once.')) { route(); return; }
      api('/api/admin/admins/' + uid + '/role', { method: 'POST', body: { role: sel.value } })
        .then(function () { toast('Role changed.'); route(); })
        .catch(function (e) { toast(e.message, true); route(); });
    }
    if (ev.target.id === 'hFilter') { hospFilter = ev.target.value; hospSearch = $('hSearch').value.trim(); route(); }
    if (ev.target.id === 'rStars') { revStars = ev.target.value; revSearch = $('rSearch').value.trim(); route(); }
    if (ev.target.id === 'tStatus') { supStatus = ev.target.value; supSearch = $('tSearch').value.trim(); route(); }
    if (ev.target.id === 'dCat') { docCat = ev.target.value; docSearch = $('dSearch').value.trim(); route(); }
    if (ev.target.id === 'mFilter') { memFilter = ev.target.value; memSearch = $('mSearch').value.trim(); route(); }
  });

  // ------------------------------------------------------------------ start
  if (session && session.accessToken && session.user && session.user.role === 'admin') showApp();
  else showLogin('');
})();
