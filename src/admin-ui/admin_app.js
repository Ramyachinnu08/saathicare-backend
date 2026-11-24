/* SathiCare Admin - Part 1: login, dashboard, partners, bookings, partner assignment */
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
  function showApp() {
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('who').textContent = session.user.name + ' (' + session.user.phone + ')';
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
    ['dashboard', 'Dashboard', 1], ['patients', 'Patient Management', 2], ['partners', 'Partner Management', 1],
    ['hospitals', 'Hospital Management', 3], ['services', 'Service Management', 3], ['bookings', 'Booking Management', 1],
    ['assign', 'Partner Assignment', 1], ['live', 'Live Visit Tracking', 2], ['documents', 'Document Management', 3],
    ['payments', 'Payment Management', 2], ['wallet', 'Wallet Management', 2], ['membership', 'Membership Management', 3],
    ['emergency', 'Emergency Management', 2], ['notifications', 'Notification Management', 4], ['reviews', 'Reviews & Ratings', 4],
    ['areas', 'Service Areas', 3], ['reports', 'Reports & Analytics', 4], ['support', 'Support Management', 4],
    ['roles', 'Admin Roles & Permissions', 4], ['settings', 'Settings', 4]
  ];
  function buildNav() {
    $('nav').innerHTML = NAV.map(function (n, i) {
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

  var routeToken = 0;
  async function route() {
    if (!session) return;
    var h = (location.hash || '#dashboard').slice(1);
    var parts = h.split('/');
    var page = parts[0], id = parts[1];
    var my = ++routeToken;
    loading();
    try {
      var html;
      if (page === 'dashboard') { setActive('dashboard', 'Dashboard'); html = await dashboardPage(); }
      else if (page === 'partners') { setActive('partners', 'Partner Management'); html = await partnersPage(); }
      else if (page === 'partner' && id) { setActive('partners', 'Partner Details'); html = await partnerPage(id); }
      else if (page === 'bookings') { setActive('bookings', 'Booking Management'); html = await bookingsPage(); }
      else if (page === 'booking' && id) { setActive('bookings', 'Booking Details'); html = await bookingPage(id); }
      else if (page === 'assign') { setActive('assign', 'Partner Assignment'); html = await assignPage(); }
      else { html = soonPage(page); }
      if (my === routeToken) view.innerHTML = html;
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
      ' of the admin panel and is not built yet. Dashboard, Partner Management, Booking Management and Partner Assignment are ready to use now.</p></div>';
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
      card('Total Patients', c.total_patients, '') +
      card('Total Partners', c.total_partners, 'c-blue', '#partners') +
      card('Verified Partners', c.verified_partners, 'c-green', '#partners') +
      card('Pending Partner Approvals', c.pending_partners, 'c-orange', '#partners') +
      card('Total Bookings', c.total_bookings, '', '#bookings') +
      card('New Bookings Today', c.new_bookings, 'c-blue', '#bookings') +
      card('Waiting For Partner', c.awaiting_partner, 'c-orange', '#assign') +
      card('Active Visits', c.active_visits, 'c-purple', '#bookings') +
      card('Completed Visits', c.completed_visits, 'c-green', '#bookings') +
      card('Cancelled Bookings', c.cancelled_bookings, 'c-red', '#bookings') +
      card('Total Revenue', rs(c.total_revenue), 'c-green') +
      card('Pending Payments', rs(c.pending_payments), 'c-orange') +
      card('Emergency Requests', c.emergency_requests, 'c-red') +
      '</div>';
    s += '<div class="panel"><h2>Quick actions</h2><div class="quick">' +
      '<a class="btn primary" href="#assign">Assign partners</a><a class="btn ghost" href="#bookings">All bookings</a>' +
      '<a class="btn ghost" href="#partners">Partners</a></div></div>';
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
    s += '<div class="head-row"><h2>' + esc(p.name) + '</h2>' + verifiedPill(p) + partnerStatusPill(p.status) + '<div class="spacer"></div>' +
      (p.verified
        ? '<button class="btn red" data-act="approve" data-id="' + p.uid + '" data-val="0">Remove approval</button>'
        : '<button class="btn green" data-act="approve" data-id="' + p.uid + '" data-val="1">Approve partner</button>') + '</div>';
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
    if (!finished && b.paymentStatus !== 'pending') {
      s += '<p class="note" style="margin-top:12px">Cancelling here does not refund the advance automatically yet. Refunds come in Part 2 (Payment and Wallet Management).</p>';
    }
    s += '</div>';

    s += '<div class="grid-2"><div class="panel"><h2>Patient and family</h2><dl class="kv">' +
      '<dt>Patient</dt><dd>' + esc(b.patientName) + '</dd>' +
      (d.patient ? '<dt>Age / Gender</dt><dd>' + esc(d.patient.age) + ' / ' + esc(d.patient.gender) + '</dd><dt>Condition</dt><dd>' + esc(d.patient.condition || '-') + '</dd>' +
        '<dt>Mobility</dt><dd>' + esc(d.patient.mobility) + '</dd><dt>Emergency contact</dt><dd>' + esc(d.patient.emergencyContact) + '</dd>' : '') +
      '<dt>Booked by</dt><dd>' + esc(d.family ? d.family.name : '-') + '</dd><dt>Family mobile</dt><dd>' + esc(d.family ? d.family.phone : '-') + '</dd></dl></div>' +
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
  });
  view.addEventListener('change', function (ev) {
    if (ev.target.id === 'pFilter') { partnerFilter = ev.target.value; partnerSearch = $('pSearch').value.trim(); route(); }
    if (ev.target.id === 'bFilter') { bookingFilter = ev.target.value; bookingSearch = $('bSearch').value.trim(); route(); }
  });

  // ------------------------------------------------------------------ start
  if (session && session.accessToken && session.user && session.user.role === 'admin') showApp();
  else showLogin('');
})();
