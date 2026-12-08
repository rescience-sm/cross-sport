import {
    auth, db, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged,
    collection, doc, addDoc, getDocs, getDocFromServer, getDocsFromServer, setDoc, updateDoc, onSnapshot, query, where,
    runTransaction, serverTimestamp, Timestamp
} from './firebase.js';

const $ = id => document.getElementById(id);
const value = id => $(id).value.trim();
const zone = 'Europe/Zagreb';
const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
const day = () => localDate.format(new Date());
const displayDay = date => date ? date.split('-').reverse().join('.') + '.' : '—';
const instant = (ms, options = { dateStyle: 'medium', timeStyle: 'short' }) =>
    new Intl.DateTimeFormat('hr-HR', { timeZone: zone, ...options }).format(ms);
const escapeHtml = text => String(text ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
const icons = () => window.lucide?.createIcons();
const coll = name => collection(db, name);
const record = (name, id) => doc(db, name, id);
const memberRef = uid => record('members', uid);
const rows = snapshot => snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
const buttonStyle = 'px-4 py-2 rounded-xl bg-brand-lime text-black font-bold text-xs cursor-pointer disabled:opacity-50';
const mutedButton = 'px-3 py-2 rounded-xl bg-brand-dark border border-brand-border text-white text-xs cursor-pointer';
const panelStyle = 'bg-brand-card border border-brand-border rounded-2xl p-5 space-y-3';
const inputStyle = 'w-full bg-brand-dark border border-brand-border rounded-xl px-3 py-2 text-sm text-white';
const monthsHr = ['Siječanj', 'Veljača', 'Ožujak', 'Travanj', 'Svibanj', 'Lipanj', 'Srpanj', 'Kolovoz', 'Rujan', 'Listopad', 'Studeni', 'Prosinac'];
const packs = new Map([['Grupni treninzi', 35], ['Grupni + Open Gym', 45], ['Open Gym Mjesečna', 30]]);
const categories = ['CrossFit', 'Snaga', 'HIIT', 'Mobilnost', 'Funkcionalni'];
const progressFields = ['Čučanj (1RM)', 'Mrtvo dizanje (1RM)', 'Tjelesna masa'];
const state = { currentFilter: 'sve', adminFilter: 'sve', members: [], classes: [] };
let user, profile, profileStop, subscriptions = [], registering = false;
let groups = [], sessions = [], bookings = [], notices = [], direct = [], contacts = [], sent = [];
let personal = {}, occupancy = null, activeMember = null, historyYear, nextSession, qrHandled = false;
let memberBookings = null, memberBookingsStop;
let profileVerified = false, membersVerified = false;
let refreshProfile;
const busyButtons = new WeakSet();

const isAdmin = () => profile?.role === 'admin';
const hasAccess = () => isAdmin() || profile?.approved === true;
const memberCode = uid => 'M-' + uid.slice(0, 8).toUpperCase();
const lastPayment = member => member?.payments?.at(-1);
const shiftDay = (date, offset) => {
    const end = new Date(date + 'T00:00:00Z');
    end.setUTCDate(end.getUTCDate() + offset);
    return end.toISOString().slice(0, 10);
};
const previousDay = date => shiftDay(date, -1);
const paymentTotal = payments => {
    const cents = payments.reduce((sum, payment) => sum + Math.round((payment.amount ?? 0) * 100), 0);
    return new Intl.NumberFormat('hr-HR', { maximumFractionDigits: 2 }).format(cents / 100);
};

function activeUntil(member, date = day()) {
    if (!member?.approved) return '';
    const periods = [...(member.payments || [])].sort((a, b) => a.start.localeCompare(b.start));
    let end = date;
    for (const period of periods) {
        if (period.start > end) break;
        if (period.end > end) end = period.end;
    }
    return end > date ? previousDay(end) : '';
}

const isActive = member => Boolean(activeUntil(member));

function expiration(member) {
    const date = day();
    const active = activeUntil(member, date);
    if (active) return active;
    const end = (member.payments || []).reduce((latest, period) =>
        period.start <= date && period.end > latest ? period.end : latest, '');
    return end ? previousDay(end) : '';
}

function addMonths(date, months) {
    const [year, month, dateOfMonth] = date.split('-').map(Number);
    const target = new Date(Date.UTC(year, month - 1 + months, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(dateOfMonth, last));
    return target.toISOString().slice(0, 10);
}

// Pretvara datum i vrijeme termina u Delnicama u UTC, uključujući ljetno računanje vremena.
function zagrebInstant(date, time) {
    const target = Date.parse(date + 'T' + time + ':00Z');
    const format = new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
    let candidate = target;
    for (let attempt = 0; attempt < 3; attempt++) {
        const wallTime = format.format(candidate).replace(' ', 'T');
        const correction = target - Date.parse(wallTime + ':00Z');
        if (correction === 0) return candidate;
        candidate += correction;
    }
    throw new Error('Odabrano vrijeme ne postoji zbog promjene sata.');
}

function showError(error) {
    const messages = {
        'auth/invalid-credential': 'Provjeri e-mail i lozinku.',
        'auth/email-already-in-use': 'Račun s tom adresom već postoji. Prijavi se da dovršiš registraciju.',
        'auth/weak-password': 'Lozinka ne ispunjava uvjete.',
        'auth/network-request-failed': 'Provjeri internetsku vezu i pokušaj ponovno.',
        'permission-denied': 'Firestore je odbio pristup. Provjeri svoje ovlasti i objavljena pravila.',
        unavailable: 'Firestore je trenutačno nedostupan. Pokušaj ponovno.'
    };
    return messages[error.code] || (error.code ? 'Došlo je do pogreške. Pokušaj ponovno.' : error.message);
}

async function act(button, operation, success, onError = showToast) {
    if (button && busyButtons.has(button)) return false;
    if (button) {
        busyButtons.add(button);
        button.disabled = true;
    }
    try {
        await operation();
        if (success) showToast(success);
        return true;
    } catch (error) {
        onError(showError(error));
        return false;
    } finally {
        if (button) {
            busyButtons.delete(button);
            button.disabled = false;
        }
    }
}

function authMessage(message) {
    $('auth-feedback').textContent = message;
    $('auth-feedback').classList.toggle('hidden', !message);
}

function showLogin(message = '') {
    $('app-container').classList.add('hidden');
    $('login-screen').classList.remove('hidden');
    authMessage(message);
    for (const id of ['inbox-modal', 'message-modal', 'accreditation-modal', 'member-history-modal',
        'calendar-export-modal', 'pdf-options-modal']) $(id).classList.add('hidden');
    $('training-editor').close();
    openedMessages.clear();
}

function switchAuthTab(tab) {
    const register = tab === 'register';
    $('login-form').classList.toggle('hidden', register);
    $('register-form').classList.toggle('hidden', !register);
    $('auth-heading').textContent = register ? 'Registracija novog člana' : 'Prijava za članove';
    for (const name of ['login', 'register']) {
        const active = name === tab;
        $('tab-' + name + '-btn').className = 'w-1/2 py-2 rounded-xl text-xs font-bold transition ' +
            (active ? 'bg-brand-lime text-black' : 'text-brand-muted hover:text-white');
    }
    authMessage('');
}

function stopData() {
    subscriptions.forEach(stop => stop());
    subscriptions = [];
    memberBookingsStop?.();
    memberBookings = null;
    groups = []; sessions = []; bookings = []; notices = []; direct = []; contacts = []; sent = [];
    personal = {}; occupancy = null; state.members = []; state.classes = []; activeMember = null;
    membersVerified = false;
    for (const id of ['admin-members-tbody', 'inbox-messages-list', 'sent-messages-list', 'msg-recipient',
        'msg-body', 'training-fields', 'accreditation-qr-container', 'mh-months-grid', 'mh-bookings',
        'mh-member-name', 'mh-member-phone', 'mh-member-id', 'mh-validity', 'accreditation-member-name',
        'accreditation-member-id', 'accreditation-member-expiry', 'admin-groups-list', 'admin-sessions-list']) {
        $(id).replaceChildren();
    }
    for (const field of ['name', 'phone', 'email', 'address', 'oib', 'birth', 'note']) $('mh-edit-' + field).value = '';
    for (const input of $('progress-fields').querySelectorAll('input')) delete input.dataset.edited;
}

function watch(ref, handler, includeMetadataChanges = false) {
    subscriptions.push(onSnapshot(ref, { includeMetadataChanges }, snapshot => {
        handler(snapshot);
        render();
    }, error => showToast(showError(error))));
}

function startData(uid) {
    watch(coll('groups'), snapshot => { groups = rows(snapshot); });
    watch(coll('sessions'), snapshot => { sessions = rows(snapshot); });
    watch(query(coll('bookings'), where('uid', '==', uid)), snapshot => { bookings = rows(snapshot); });
    watch(record('personal', uid), snapshot => { personal = snapshot.data() || {}; });
    watch(record('settings', 'gym'), snapshot => { occupancy = snapshot.data() || null; });
    watch(query(coll('notifications'), where('broadcast', '==', true)), snapshot => { notices = rows(snapshot); });
    watch(query(coll('notifications'), where('recipients', 'array-contains', uid)), snapshot => { direct = rows(snapshot); });
    watch(isAdmin() ? coll('contacts') : query(coll('contacts'), where('from', '==', uid)), snapshot => { contacts = rows(snapshot); });
    if (isAdmin()) {
        watch(coll('notifications'), snapshot => { sent = rows(snapshot); });
        watch(coll('members'), receiveMembers, true);
    }
}

function receiveMembers(snapshot) {
    membersVerified = !snapshot.metadata.fromCache;
    state.members = rows(snapshot);
    if (membersVerified) openQrProfile();
}

function watchUser(account) {
    const hadUser = !!user;
    profileStop?.();
    stopData();
    user = account;
    profile = null;
    profileVerified = false;
    refreshProfile = null;
    qrHandled = false;
    showLogin(account ? 'Učitavanje računa…' : '');
    if (!account) {
        if (hadUser) resetLogin();
        return;
    }
    const ref = memberRef(account.uid);
    const receiveProfile = snapshot => {
        profileVerified = !snapshot.metadata.fromCache;
        if (!snapshot.exists() && !profileVerified) return;
        const previousRole = profile?.role;
        const previousAccess = hasAccess();
        profile = snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null;
        if (!profile) {
            stopData();
            switchAuthTab('register');
            showLogin('Dovrši registraciju podacima o članu.');
            $('reg-email').value = account.email;
            $('reg-email').readOnly = true;
            $('reg-password').required = false;
            $('reg-password').value = '';
            $('register-password-field').classList.add('hidden');
            $('tab-login-btn').classList.add('hidden');
            $('pending-logout').classList.remove('hidden');
            return;
        }
        if (!hasAccess()) {
            stopData();
            showLogin('Registracija je zaprimljena. Tvoj račun čeka odobrenje administratora.');
            $('login-form').classList.add('hidden');
            $('register-form').classList.add('hidden');
            $('auth-tabs').classList.add('hidden');
            $('pending-logout').classList.remove('hidden');
            return;
        }
        if (!previousAccess || previousRole !== profile.role) {
            if (previousRole === 'admin' && !isAdmin()) {
                showLogin();
                $('admin-properties-dropdown').classList.add('hidden');
            }
            stopData();
            startData(account.uid);
            $('login-screen').classList.add('hidden');
            $('app-container').classList.remove('hidden');
            $('admin-nav').classList.toggle('hidden', !isAdmin());
            navigateTo('dashboard');
            if (!isAdmin() && new URLSearchParams(location.search).has('clan')) {
                showToast('Provjera iskaznice dostupna je administratoru.');
            }
        }
        render();
    };
    profileStop = onSnapshot(ref, { includeMetadataChanges: true }, receiveProfile, error => showLogin(showError(error)));
    refreshProfile = async () => {
        const snapshot = await getDocFromServer(ref);
        if (user === account && !profileVerified) receiveProfile(snapshot);
    };
}

function resetLogin() {
    $('login-form').reset();
    $('register-form').reset();
    $('reg-email').readOnly = false;
    $('reg-password').required = true;
    $('register-password-field').classList.remove('hidden');
    $('tab-login-btn').classList.remove('hidden');
    $('auth-tabs').classList.remove('hidden');
    $('pending-logout').classList.add('hidden');
    switchAuthTab('login');
}

function logoutUser() {
    act(null, () => signOut(auth));
}

function installAuth() {
    $('login-current-date').textContent = displayDay(day());
    $('dashboard-short-date').textContent = instant(Date.now(), { weekday: 'short', day: 'numeric', month: 'short' });
    $('reg-birth').max = day();
    $('login-form').addEventListener('submit', event => {
        event.preventDefault();
        authMessage('');
        act(event.submitter, () => signInWithEmailAndPassword(auth, value('login-email'), $('login-password').value), '', authMessage);
    });
    $('register-form').addEventListener('submit', event => {
        event.preventDefault();
        authMessage('');
        act(event.submitter, async () => {
            const data = {
                name: value('reg-name'), email: value('reg-email'), phone: value('reg-phone'),
                address: value('reg-address'), oib: value('reg-oib'), birth: value('reg-birth'),
                role: 'member', approved: false, package: 'Grupni treninzi', price: 35, createdAt: serverTimestamp()
            };
            if (!data.name || !data.phone || !data.address || data.birth > day()) throw new Error('Provjeri podatke za registraciju.');
            registering = true;
            try {
                const account = auth.currentUser || (await createUserWithEmailAndPassword(auth, data.email, $('reg-password').value)).user;
                data.email = account.email;
                await setDoc(memberRef(account.uid), data);
                $('register-form').reset();
            } finally {
                registering = false;
                watchUser(auth.currentUser);
            }
        }, '', authMessage);
    });
    onAuthStateChanged(auth, account => {
        if (!registering) watchUser(account);
    });
}

 
function render() {
    if (!hasAccess()) return;
    $('topbar-username').textContent = profile.name;
    $('topbar-initials').textContent = profile.name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
    renderSchedule();
    renderPlan();
    renderProgress();
    renderOccupancy();
    renderCard();
    renderNotices();
    if (isAdmin()) {
        renderAdminMembers();
        renderTrainingAdmin();
        if (activeMember) renderPaymentHistory();
    }
    icons();
}

function renderSchedule() {
    const mine = new Set(bookings.map(booking => booking.session));
    state.classes = sessions.filter(session => !session.cancelled && session.start.toMillis() > Date.now())
        .sort((a, b) => a.start.toMillis() - b.start.toMillis())
        .map(session => {
            const group = groups.find(item => item.id === session.group);
            return {
                ...session, reserved: mine.has(session.id),
                time: instant(session.start.toMillis()), title: group?.name || 'Grupni trening',
                category: group?.category, trainer: group?.trainer || '—', duration: session.minutes + ' min',
                maxSpots: session.capacity, spotsLeft: session.capacity - session.booked,
                icon: 'dumbbell', iconColor: 'text-brand-lime'
            };
        });
    renderTodayClasses();
    renderFullSchedule();
    nextSession = state.classes.find(session => session.reserved) || state.classes[0];
    $('next-title').textContent = nextSession?.title || 'Nema nadolazećih termina';
    $('next-meta').textContent = nextSession ? nextSession.time + ' • ' + nextSession.hall : '';
    $('next-for-you-btn').classList.toggle('hidden', !nextSession);
    $('next-for-you-btn').textContent = nextSession?.reserved ? 'Otkaži rezervaciju' : nextSession?.spotsLeft ? 'Rezerviraj' : 'Popunjeno';
    $('next-for-you-btn').disabled = !!nextSession && !nextSession.reserved && !nextSession.spotsLeft;
}

function toggleNextForYou(button) {
    if (nextSession) toggleReservation(nextSession.id, button);
}

function toggleReservation(id, button) {
    const session = state.classes.find(item => item.id === id);
    if (!session) return;
    const uid = user.uid;
    const reserve = !session.reserved;
    const bookingRef = record('bookings', id + '_' + uid);
    const sessionRef = record('sessions', id);
    act(button, () => runTransaction(db, async transaction => {
        const sessionDoc = await transaction.get(sessionRef);
        const bookingDoc = await transaction.get(bookingRef);
        const live = sessionDoc.data();
        if (!live || live.cancelled || live.start.toMillis() <= Date.now()) throw new Error('Termin više nije dostupan.');
        if (reserve === bookingDoc.exists()) return;
        if (reserve) {
            if (live.booked >= live.capacity) throw new Error('Termin je popunjen.');
            transaction.set(bookingRef, { uid, session: id });
        } else {
            transaction.delete(bookingRef);
        }
        transaction.update(sessionRef, { booked: live.booked + (reserve ? 1 : -1) });
    }), reserve ? 'Termin je rezerviran.' : 'Rezervacija je otkazana.');
}

function openCalendarModal(id) {
    const session = state.classes.find(item => item.id === id);
    if (!session) return;
    const start = session.start.toMillis();
    const end = start + session.minutes * 60_000;
    const iso = ms => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
    const title = session.title + ' – CrossSport Delnice';
    $('cal-modal-title').textContent = session.title;
    $('cal-modal-meta').textContent = session.time + ' • ' + session.duration + ' • ' + session.hall;
    $('cal-google-link').href = 'https://calendar.google.com/calendar/render?' + new URLSearchParams({
        action: 'TEMPLATE', text: title, dates: iso(start) + '/' + iso(end), location: session.hall
    });
    const calendarText = text => text.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[;,]/g, '\\$&');
    $('cal-ics-btn').onclick = () => {
        download('crosssport-termin.ics', [
            'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CrossSport Delnice//HR', 'BEGIN:VEVENT',
            'UID:' + session.id + '@crosssport-delnice', 'DTSTAMP:' + iso(Date.now()),
            'DTSTART:' + iso(start), 'DTEND:' + iso(end), 'SUMMARY:' + calendarText(title),
            'LOCATION:' + calendarText(session.hall), 'END:VEVENT', 'END:VCALENDAR', ''
        ].join('\r\n'), 'text/calendar');
        closeCalendarModal();
    };
    $('calendar-export-modal').classList.remove('hidden');
    icons();
}

function renderAdminMembers() {
    if (!isAdmin()) return;
    const search = value('admin-search-input').toLowerCase();
    const all = state.members.map(member => ({
        ...member, paid: isActive(member), validUntil: expiration(member)
    }));
    const active = all.filter(member => member.paid);
    const pending = all.filter(member => member.approved === false);
    const month = day().slice(0, 7);
    const revenue = paymentTotal(all.flatMap(member => member.payments || [])
        .filter(payment => payment.recorded.startsWith(month)));
    $('admin-stat-total').textContent = all.length;
    $('admin-stat-paid').textContent = active.length;
    $('admin-stat-unpaid').textContent = all.length - active.length - pending.length;
    $('admin-stat-revenue').textContent = revenue + ' €';
    $('admin-pending-count').textContent = pending.length;
    const visible = all.filter(member =>
        [member.name, member.email, member.package, memberCode(member.id)].some(text => text?.toLowerCase().includes(search)) &&
        ({ sve: true, pending: !member.approved, placeno: member.paid, neplaceno: member.approved && !member.paid })[state.adminFilter]
    );
    $('admin-members-tbody').innerHTML = visible.map(member => {
        const id = member.id;
        const status = !member.approved ? 'Čeka odobrenje' : member.paid ? 'Aktivno' : 'Neaktivno';
        const color = !member.approved ? 'text-amber-300' : member.paid ? 'text-emerald-400' : 'text-rose-400';
        return `<tr class="hover:bg-brand-dark/50">
            <td class="py-3.5 px-3"><button class="text-left" onclick="openMemberHistoryModal('${id}')">
                <span class="font-semibold text-white hover:text-brand-lime">${escapeHtml(member.name)}</span>
                <span class="text-[10px] text-brand-muted">(${memberCode(id)})</span>
                <div class="text-[11px] text-brand-muted">${escapeHtml(member.email)}</div>
            </button></td>
            <td class="px-3 text-xs">${escapeHtml(member.package)}</td><td class="px-3 text-xs">${member.price} €</td>
            <td class="px-3 text-xs">${displayDay(member.validUntil)}</td>
            <td class="px-3 text-xs font-semibold ${color}">${status}</td>
            <td class="px-3 text-right whitespace-nowrap">
                ${member.approved ? '' : `<button class="${buttonStyle}" onclick="approveMember('${id}', this)">Odobri člana</button>`}
                <button class="${mutedButton}" onclick="openMemberHistoryModal('${id}')">${member.approved ? 'Evidencija' : 'Profil'}</button>
            </td></tr>`;
    }).join('') || '<tr><td colspan="6" class="py-8 text-center text-xs text-brand-muted">Nema pronađenih članova.</td></tr>';
}

function approveMember(id, button) {
    if (isAdmin()) act(button, () => updateDoc(memberRef(id), { approved: true }), 'Član je odobren.');
}

function openQrProfile() {
    const uid = new URLSearchParams(location.search).get('clan');
    if (!isAdmin() || !uid || qrHandled) return;
    qrHandled = true;
    navigateTo('admin');
    if (state.members.some(member => member.id === uid)) openMemberHistoryModal(uid);
    else showToast('Članska iskaznica nije pronađena.');
}

function resetPaymentForm() {
    $('mh-payment-form').reset();
    $('mh-payment-start').value = day();
}

function openMemberHistoryModal(id) {
    const member = isAdmin() && state.members.find(item => item.id === id);
    if (!member) return;
    activeMember = id;
    memberBookingsStop?.();
    memberBookings = null;
    historyYear = Number(day().slice(0, 4));
    for (const field of ['name', 'phone', 'email', 'address', 'oib', 'birth', 'note']) {
        $('mh-edit-' + field).value = member[field] || '';
    }
    $('mh-edit-package').value = member.package + '|' + member.price;
    $('mh-role-form').dataset.currentRole = member.role;
    $('mh-role').value = member.role;
    resetPaymentForm();
    $('member-history-modal').classList.remove('hidden');
    renderPaymentHistory();
    memberBookingsStop = onSnapshot(query(coll('bookings'), where('uid', '==', id)), snapshot => {
        memberBookings = new Set(rows(snapshot).map(item => item.session));
        renderPaymentHistory();
    }, error => {
        $('mh-bookings').textContent = showError(error);
    });
    icons();
}

function closeMemberHistoryModal() {
    activeMember = null;
    memberBookingsStop?.();
    memberBookings = null;
    $('member-history-modal').classList.add('hidden');
}

function changeMemberHistoryYear(year) {
    historyYear = year;
    renderPaymentHistory();
}

function renderPaymentHistory() {
    const member = state.members.find(item => item.id === activeMember);
    if (!member) return;
    const payments = member.payments || [];
    $('mh-member-id').textContent = memberCode(member.id);
    $('mh-member-name').textContent = member.name;
    $('mh-member-package').textContent = member.package + ' • ' + member.price + ' €/mj';
    $('mh-member-phone').textContent = [member.phone, member.address].filter(Boolean).join(' • ');
    const until = activeUntil(member);
    $('mh-validity').textContent = !membersVerified || !navigator.onLine
        ? 'Provjera članarine trenutačno nije dostupna.'
        : until ? 'Aktivno do ' + displayDay(until) : member.approved ? 'Članarina neaktivna' : 'Čeka odobrenje';
    $('mh-pay-btn').disabled = !member.approved;
    $('mh-undo-btn').disabled = !payments.length;
    const roleForm = $('mh-role-form');
    if (roleForm.dataset.currentRole !== member.role) {
        roleForm.dataset.currentRole = member.role;
        $('mh-role').value = member.role;
    }
    roleForm.classList.toggle('hidden', member.id === user.uid);
    const upcoming = state.classes.filter(session => memberBookings?.has(session.id));
    $('mh-bookings').textContent = !memberBookings ? 'Učitavanje rezervacija…' : upcoming.length
        ? upcoming.map(session => session.title + ' • ' + session.time).join(' | ')
        : 'Nema nadolazećih rezervacija.';
    $('mh-year-tabs').innerHTML = [historyYear - 1, historyYear, historyYear + 1].map(year =>
        `<button class="${year === historyYear ? buttonStyle : mutedButton}" onclick="changeMemberHistoryYear(${year})">${year}</button>`
    ).join('');
    const yearly = payments.filter(payment => payment.recorded.startsWith(String(historyYear)));
    $('mh-year-summary').textContent = paymentTotal(yearly) + ' €';
    $('mh-months-grid').innerHTML = monthsHr.map((month, index) => {
        const start = historyYear + '-' + String(index + 1).padStart(2, '0') + '-01';
        const end = addMonths(start, 1);
        const covered = payments.filter(payment => payment.start < end && start < payment.end);
        return `<div class="p-3 rounded-2xl border ${covered.length ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-brand-dark border-brand-border'}">
            <div class="text-xs font-bold text-white">${month}</div>
            <div class="mt-2 text-[11px] ${covered.length ? 'text-emerald-400' : 'text-brand-muted'}">
            ${covered.length ? covered.map(payment => displayDay(payment.start > start ? payment.start : start)
                + ' – ' + displayDay(previousDay(payment.end < end ? payment.end : end))).join('<br>') : 'Bez članarine'}
            </div></div>`;
    }).join('');
}

function saveEditedMemberDetails(button) {
    if (!isAdmin() || !activeMember) return;
    const updates = Object.fromEntries(['name', 'phone', 'address', 'oib', 'birth', 'note'].map(field => [field, value('mh-edit-' + field)]));
    [updates.package, updates.price] = value('mh-edit-package').split('|');
    updates.price = Number(updates.price);
    act(button, () => {
        if (!updates.name || !/^\d{11}$/.test(updates.oib) || !updates.birth || updates.birth > day() || !packs.has(updates.package)) {
            throw new Error('Provjeri ime, datum rođenja, OIB i paket.');
        }
        return updateDoc(memberRef(activeMember), updates);
    }, 'Podaci su spremljeni.');
}

function saveMemberRole(event) {
    event.preventDefault();
    const member = isAdmin() && state.members.find(item => item.id === activeMember);
    const role = value('mh-role');
    if (!member || member.id === user.uid || !['admin', 'member'].includes(role) || role === member.role) return;
    const action = role === 'admin' ? 'Dodijeliti' : 'Ukinuti';
    if (!confirm(action + ' administratorski pristup za ' + member.name + '?')) return;

    const adminRef = memberRef(user.uid);
    const targetRef = memberRef(member.id);
    act(event.submitter, () => runTransaction(db, async transaction => {
        const admin = (await transaction.get(adminRef)).data();
        const target = (await transaction.get(targetRef)).data();
        if (admin?.role !== 'admin') throw new Error('Tvoj račun više nema administratorski pristup.');
        if (target?.role !== member.role) throw new Error('Uloga se u međuvremenu promijenila. Provjeri profil i pokušaj ponovno.');
        transaction.update(targetRef, role === 'admin' ? { role, approved: true } : { role });
    }), 'Uloga je spremljena.');
}

async function recordPayment(button, undo = false) {
    if (!isAdmin() || !activeMember) return;
    const memberId = activeMember;
    const ref = memberRef(memberId);
    const start = value('mh-payment-start');
    const until = value('mh-payment-until');
    const amountInput = $('mh-payment-amount');
    const enteredAmount = amountInput.value;
    const amount = enteredAmount ? amountInput.valueAsNumber : null;
    const expected = lastPayment(state.members.find(item => item.id === memberId));
    const paymentId = doc(coll('members')).id;
    const recorded = day();
    if (!undo && (!start || !until || start > until)) {
        showToast('Odaberi datume. Završetak mora biti isti dan ili nakon početka.');
        return;
    }
    const saved = await act(button, () => runTransaction(db, async transaction => {
        const member = (await transaction.get(ref)).data();
        if (!member?.approved) throw new Error('Najprije odobri člana.');
        const payments = member.payments || [];
        if (undo) {
            if (!expected || payments.at(-1)?.id !== expected.id) throw new Error('Evidencija se promijenila. Pokušaj ponovno.');
            transaction.update(ref, { payments: payments.slice(0, -1) });
            return;
        }
        const end = shiftDay(until, 1);
        if (end <= until) throw new Error('Odaberi raniji završni datum.');
        transaction.update(ref, { payments: [...payments, {
            id: paymentId, recorded, start, end, amount
        }] });
    }), undo ? 'Zadnja uplata je poništena.' : 'Uplata je evidentirana.');
    if (saved && !undo && activeMember === memberId && value('mh-payment-start') === start &&
        value('mh-payment-until') === until && amountInput.value === enteredAmount) {
        resetPaymentForm();
    }
}

function renderCard() {
    const verified = profileVerified && navigator.onLine;
    const until = activeUntil(profile);
    const active = verified && Boolean(until);
    const status = !verified ? 'Provjera nedostupna' : active ? 'Aktivno' : 'Neaktivno';
    $('card-member-name').textContent = profile.name;
    $('card-member-id').textContent = 'ID: ' + memberCode(profile.id);
    $('card-package').textContent = profile.package;
    $('card-member-expiry').textContent = active ? 'Vrijedi do ' + displayDay(until) : status;
    $('card-member-expiry').className = 'text-[11px] mt-1 ' + (active ? 'text-brand-lime' : 'text-rose-400');
    for (const id of ['membership-card-badge', 'accreditation-status-badge']) {
        $(id).textContent = status.toUpperCase();
        $(id).className = 'px-3 py-1 rounded-full text-xs font-extrabold ' + (active ? 'bg-brand-lime text-black' : 'bg-rose-500 text-white');
    }
    $('accreditation-member-id').textContent = 'ID ČLANA: ' + memberCode(profile.id);
    $('accreditation-member-name').textContent = profile.name;
    $('accreditation-member-package').textContent = profile.package;
    $('accreditation-member-expiry').textContent = active ? displayDay(until) : status;
}

function openAccreditationModal() {
    if (!hasAccess()) return;
    renderCard();
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set('clan', profile.id);
    const container = $('accreditation-qr-container');
    container.replaceChildren();
    if (window.QRCode) new window.QRCode(container, { text: url.href, width: 164, height: 164 });
    else container.textContent = 'QR se nije učitao.';
    $('accreditation-modal').classList.remove('hidden');
}

 
function renderTrainingAdmin() {
    $('admin-groups-list').innerHTML = groups.map(group =>
        `<button class="${mutedButton}" onclick="editTraining('group', '${group.id}')">${escapeHtml(group.name)}</button>`
    ).join(' ') || '<p class="text-xs text-brand-muted">Još nema grupa.</p>';
    $('admin-sessions-list').innerHTML = state.classes.map(session =>
        `<div class="flex flex-wrap gap-2 items-center justify-between border-t border-brand-border pt-2">
            <span class="text-sm">${escapeHtml(session.title)} • ${session.time} • ${session.booked}/${session.capacity}</span>
            <div class="flex gap-2"><button class="${mutedButton}" onclick="showParticipants('${session.id}', this)">Prijave</button>
            <button class="${mutedButton}" onclick="editTraining('session', '${session.id}')">Uredi</button>
            <button class="${mutedButton}" onclick="cancelSession('${session.id}', this)">Otkaži termin</button></div>
        </div>`
    ).join('') || '<p class="text-xs text-brand-muted">Još nema nadolazećih termina.</p>';
}

function editTraining(kind, id = '') {
    if (!isAdmin()) return;
    if (kind === 'session' && !groups.length) {
        showToast('Najprije dodaj grupu.');
        return;
    }
    const group = groups.find(item => item.id === id);
    const session = sessions.find(item => item.id === id);
    const options = (values, selected) => values.map(([key, label]) =>
        `<option value="${escapeHtml(key)}" ${key === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`
    ).join('');
    const field = (label, name, current = '', type = 'text', attrs = '') =>
        `<label class="block text-xs text-brand-muted">${label}
            <input name="${name}" type="${type}" value="${escapeHtml(current)}" class="${inputStyle}" ${attrs} required>
        </label>`;
    const select = (label, name, list) => `<label class="block text-xs text-brand-muted">${label}
        <select name="${name}" class="${inputStyle}" required>${list}</select></label>`;
    const form = $('training-editor-form');
    form.reset();
    $('training-status').textContent = '';
    $('training-save').classList.remove('hidden');
    form.dataset.kind = kind;
    form.dataset.item = id;
    $('training-editor-title').textContent = { group: id ? 'Uredi grupu' : 'Nova grupa',
        session: id ? 'Uredi termin' : 'Novi termin', plan: 'Plan treninga za člana' }[kind];
    if (kind === 'group') {
        $('training-fields').innerHTML = field('Naziv grupe', 'name', group?.name, 'text', 'maxlength="80"') +
            select('Vrsta treninga', 'category', options(categories.map(category => [category, category]), group?.category)) +
            field('Trener', 'trainer', group?.trainer, 'text', 'maxlength="80"');
    } else if (kind === 'session') {
        const start = session?.start.toMillis();
        $('training-fields').innerHTML = select('Grupa', 'group', options(groups.map(item => [item.id, item.name]), session?.group)) +
            field('Datum', 'date', start ? localDate.format(start) : day(), 'date', `min="${day()}"`) +
            field('Vrijeme', 'time', start ? instant(start, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '18:00', 'time') +
            field('Dvorana', 'hall', session?.hall || 'Dvorana A', 'text', 'maxlength="80"') +
            field('Trajanje (min)', 'minutes', session?.minutes || 60, 'number', 'min="5" max="300"') +
            field('Broj mjesta', 'capacity', session?.capacity || 12, 'number', 'min="1" max="100"');
    } else {
        const approved = state.members.filter(member => member.approved);
        if (!approved.length) {
            showToast('Najprije odobri člana.');
            return;
        }
        $('training-fields').innerHTML = select('Član', 'uid', options(approved.map(member =>
            [member.id, member.name + ' (' + member.email + ')']), id)) +
            field('Naziv programa', 'title', '', 'text', 'maxlength="100"') +
            Array.from({ length: 3 }, (_, index) => {
                const number = index + 1;
                return `<div class="border-t border-brand-border pt-2 space-y-2">
                    <label class="block text-xs text-brand-muted">Dan ${number}
                    <input name="day${number}" maxlength="80" class="${inputStyle}" placeholder="npr. Snaga & Core"></label>
                    <textarea aria-label="Vježbe, dan ${number}" name="exercises${number}" rows="3" maxlength="800" class="${inputStyle}"
                        placeholder="Jedna vježba po retku, npr. Čučanj | 4 × 6 (60 kg)"></textarea></div>`;
            }).join('');
        const loadPlan = () => {
            const member = state.members.find(item => item.id === form.elements.uid.value);
            form.elements.title.value = member?.plan?.title || '';
            for (let index = 1; index <= 3; index++) {
                const trainingDay = member?.plan?.days[index - 1];
                form.elements['day' + index].value = trainingDay?.name || '';
                form.elements['exercises' + index].value = trainingDay?.exercises.join('\n') || '';
            }
        };
        form.elements.uid.onchange = loadPlan;
        loadPlan();
    }
    $('training-editor').showModal();
}

function saveTraining(event) {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = event.target;
    const formData = new FormData(form);
    const field = key => String(formData.get(key) || '').trim();
    const { kind, item } = form.dataset;
    act(event.submitter, async () => {
        if (kind === 'group') {
            const data = { name: field('name'), category: field('category'), trainer: field('trainer') };
            if (!data.name || !data.trainer) throw new Error('Unesi naziv grupe i trenera.');
            if (item) await updateDoc(record('groups', item), data);
            else await addDoc(coll('groups'), data);
        } else if (kind === 'session') {
            const starts = zagrebInstant(field('date'), field('time'));
            const data = { group: field('group'), start: Timestamp.fromMillis(starts), hall: field('hall'),
                minutes: Number(field('minutes')), capacity: Number(field('capacity')) };
            if (!data.hall || starts <= Date.now()) throw new Error('Unesi dvoranu i vrijeme budućeg termina.');
            if (item) {
                const ref = record('sessions', item);
                await runTransaction(db, async transaction => {
                    const live = (await transaction.get(ref)).data();
                    if (!live || live.cancelled || live.start.toMillis() <= Date.now()) throw new Error('Termin više nije dostupan.');
                    if (live.booked > data.capacity) throw new Error('Već ima više prijavljenih članova.');
                    if (live.booked && (live.group !== data.group || live.start.toMillis() !== starts)) {
                        throw new Error('Za već rezerviran termin zadrži grupu i vrijeme ili otkaži termin i objavi novi.');
                    }
                    transaction.update(ref, data);
                });
            } else await addDoc(coll('sessions'), { ...data, booked: 0, cancelled: false });
        } else {
            const days = [1, 2, 3].map(index => ({
                name: field('day' + index), exercises: field('exercises' + index).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
            })).filter(item => item.name || item.exercises.length);
            if (!field('title') || !days.length || days.some(item => !item.name || !item.exercises.length)) {
                throw new Error('Unesi naziv programa te naziv i vježbe za svaki dan plana.');
            }
            await updateDoc(memberRef(field('uid')), { plan: { title: field('title'), days } });
        }
        $('training-editor').close();
    }, 'Spremljeno.', message => { $('training-status').textContent = message; });
}

function showParticipants(sessionId, button) {
    if (!isAdmin()) return;
    act(button, async () => {
        const snapshot = await getDocs(query(coll('bookings'), where('session', '==', sessionId)));
        const names = rows(snapshot).map(booking => state.members.find(member => member.id === booking.uid)?.name || 'Član');
        $('training-editor-title').textContent = 'Prijavljeni članovi';
        $('training-fields').innerHTML = names.map(name => `<p class="text-sm">${escapeHtml(name)}</p>`).join('')
            || '<p class="text-sm text-brand-muted">Nema prijava.</p>';
        $('training-editor-form').dataset.kind = 'participants';
        $('training-status').textContent = '';
        $('training-save').classList.add('hidden');
        $('training-editor').showModal();
    });
}

function cancelSession(id, button) {
    if (isAdmin() && confirm('Otkazati ovaj termin svim prijavljenim članovima?')) {
        act(button, () => updateDoc(record('sessions', id), { cancelled: true }), 'Termin je otkazan.');
    }
}

function renderPlan() {
    const plan = profile.plan;
    $('plan-title').textContent = plan?.title || 'Moj plan treninga';
    $('plan-status').textContent = plan ? 'Aktivni program' : 'Plan još nije dodijeljen';
    $('plan-days').innerHTML = (plan?.days || []).map((trainingDay, index) => {
        const styles = ['bg-brand-lime/15 text-brand-lime', 'bg-orange-500/15 text-orange-400', 'bg-sky-500/15 text-sky-400'];
        return `<div class="${panelStyle}">
            <span class="inline-block px-3 py-1 rounded-lg text-xs font-bold ${styles[index % styles.length]}">Dan ${index + 1} • ${escapeHtml(trainingDay.name)}</span>
            <ul class="space-y-3 text-sm">${trainingDay.exercises.map(exercise => {
                const [name, ...target] = exercise.split('|');
                return `<li class="p-3 rounded-xl bg-brand-dark border border-brand-border/60 flex justify-between gap-2">
                    <span>${escapeHtml(name.trim())}</span><span class="text-brand-lime font-semibold text-right">${escapeHtml(target.join('|').trim())}</span>
                </li>`;
            }).join('')}</ul></div>`;
    }).join('');
}

function renderOccupancy() {
    const count = occupancy?.count;
    const capacity = occupancy?.capacity;
    const percent = capacity ? Math.round(count / capacity * 100) : 0;
    $('occupancy-percent').textContent = capacity ? percent + '%' : '—';
    $('occupancy-count').textContent = capacity ? count + ' od ' + capacity + ' mjesta' : 'Nema evidencije';
    $('occupancy-label').textContent = occupancy?.updatedAt ? instant(occupancy.updatedAt.toMillis()) : 'Ručni unos';
    $('occupancy-arc').style.strokeDashoffset = 251.2 * (1 - percent / 100);
}

function saveOccupancy(event) {
    event.preventDefault();
    if (!isAdmin()) return;
    const count = Number(value('gym-count'));
    const capacity = Number(value('gym-capacity'));
    act(event.submitter, () => {
        if (count > capacity) throw new Error('Broj prisutnih premašuje kapacitet.');
        return setDoc(record('settings', 'gym'), { count, capacity, updatedAt: serverTimestamp() });
    }, 'Popunjenost je ažurirana.');
}

async function saveProgress(event) {
    event.preventDefault();
    const stats = progressFields.map((_, index) => value('stat-' + index) ? Number(value('stat-' + index)) : null);
    const ref = record('personal', user.uid);
    const date = day();
    const saved = await act(event.submitter, () => runTransaction(db, async transaction => {
        const history = (await transaction.get(ref)).data()?.squatHistory || [];
        const squatHistory = history.filter(point => point.date !== date);
        if (stats[0] !== null) squatHistory.push({ date, kg: stats[0] });
        transaction.set(ref, { stats, squatHistory: squatHistory.slice(-12) }, { merge: true });
    }), 'Napredak je spremljen.');
    if (saved) for (const input of $('progress-fields').querySelectorAll('input')) delete input.dataset.edited;
}

function renderProgress() {
    if (!$('progress-fields').hasChildNodes()) {
        $('progress-fields').innerHTML = progressFields.map((label, index) =>
            `<label class="block text-xs text-brand-muted">${label} (kg)
                <input id="stat-${index}" type="number" min="0" max="1000" step="0.1" class="${inputStyle}">
            </label>`
        ).join('');
        $('progress-form').addEventListener('submit', saveProgress);
    }
    const stats = personal.stats || [];
    const attended = bookings.filter(booking => {
        const session = sessions.find(item => item.id === booking.session);
        return session && !session.cancelled && session.start.toMillis() <= Date.now() &&
            localDate.format(session.start.toMillis()).slice(0, 7) === day().slice(0, 7);
    }).length;
    $('dashboard-progress').innerHTML = [progressFields[0], progressFields[2], 'Rezervirani održani termini'].map((label, index) =>
        `<div class="bg-brand-dark/60 rounded-xl p-2 text-center border border-brand-border/50">
            <div class="text-brand-lime font-bold text-sm">${index === 2 ? attended : stats[index * 2] == null ? '—' : stats[index * 2] + ' kg'}</div>
            <div class="text-[11px] text-brand-muted mt-0.5">${label}</div></div>`
    ).join('');
    const history = (personal.squatHistory || []).filter(point => Number.isFinite(point?.kg));
    const values = history.map(point => point.kg);
    const minimum = Math.min(...values);
    const range = Math.max(5, Math.max(...values) - minimum);
    const points = values.map((kg, index) => [10 + index * 280 / Math.max(1, values.length - 1), 65 - (kg - minimum) * 55 / range]);
    $('progress-chart').classList.toggle('hidden', !points.length);
    const line = points.map(([x, y]) => x + ',' + y).join(' ');
    $('progress-chart-line').setAttribute('points', line);
    $('progress-chart-fill').setAttribute('points', points.length > 1 ? '10,80 ' + line + ' 290,80' : '');
    $('progress-chart-points').innerHTML = points.map(([x, y], index) =>
        `<circle cx="${x}" cy="${y}" r="4" fill="#b8f227"><title>${escapeHtml(history[index].date)} • ${values[index]} kg</title></circle>`
    ).join('');
    for (let index = 0; index < progressFields.length; index++) {
        const input = $('stat-' + index);
        if (document.activeElement !== input && !input.dataset.edited) input.value = stats[index] ?? '';
    }
    $('progress-bookings').textContent = 'Održani termini s tvojom rezervacijom ovaj mjesec: ' + attended;
    const goals = personal.goals || [];
    $('goals-list').innerHTML = goals.map((goal, index) =>
        `<div class="flex items-center justify-between gap-2">
            <button class="text-sm text-left ${goal.done ? 'text-brand-lime' : 'text-white'}" onclick="changeGoal(${index}, false, this)"
                aria-pressed="${goal.done}">${goal.done ? '✓' : '○'} ${escapeHtml(goal.text)}</button>
            <button class="text-xs text-brand-muted" aria-label="Ukloni cilj" onclick="changeGoal(${index}, true, this)">×</button></div>`
    ).join('');
    const completed = goals.filter(goal => goal.done).length;
    $('goals-counter').textContent = completed + ' / ' + goals.length;
    $('goals-progress-bar').style.width = (goals.length ? completed / goals.length * 100 : 0) + '%';
}

function changeGoal(index, remove, button, text) {
    const ref = record('personal', user.uid);
    const expected = personal.goals?.[index]?.id;
    const newId = doc(coll('personal')).id;
    return act(button, () => runTransaction(db, async transaction => {
        const goals = (await transaction.get(ref)).data()?.goals || [];
        if (index < 0) {
            if (goals.length >= 20) throw new Error('Možeš imati do 20 ciljeva.');
            goals.push({ id: newId, text, done: false });
        } else {
            const current = goals.findIndex(goal => goal.id === expected);
            if (current < 0) return;
            if (remove) goals.splice(current, 1);
            else goals[current].done = !goals[current].done;
        }
        transaction.set(ref, { goals }, { merge: true });
    }));
}

 
function inboxItems() {
    const staff = isAdmin();
    const messages = [...notices, ...direct].map(item => ({ ...item, sender: 'Uprava', key: 'notice_' + item.id }));
    const requests = staff ? contacts.map(item => ({
        ...item, sender: state.members.find(member => member.id === item.from)?.name || 'Član', key: 'contact_' + item.id
    })) : [];
    return [...messages, ...requests].sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
}

function safeMessage(markup) {
    const documentFragment = new DOMParser().parseFromString(markup, 'text/html');
    const allowed = new Set(['B', 'STRONG', 'I', 'EM', 'BR', 'DIV', 'P', 'UL', 'OL', 'LI', 'A', 'SPAN']);
    function clean(node) {
        if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent);
        if (node.nodeType !== Node.ELEMENT_NODE) return '';
        if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.tagName)) return '';
        const children = [...node.childNodes].map(clean).join('');
        if (!allowed.has(node.tagName)) return children;
        if (node.tagName === 'BR') return '<br>';
        if (node.tagName === 'A') {
            const href = node.getAttribute('href') || '';
            return /^https?:\/\//i.test(href)
                ? `<a href="${escapeHtml(href)}" class="underline" target="_blank" rel="noopener noreferrer">${children}</a>` : children;
        }
        const tag = node.tagName.toLowerCase();
        return '<' + tag + '>' + children + '</' + tag + '>';
    }
    return [...documentFragment.body.childNodes].map(clean).join('');
}

function renderNotices() {
    const items = inboxItems();
    const unread = items.filter(item => !personal.read?.[item.key]).length;
    $('msg-unread-badge').classList.toggle('hidden', !unread);
    $('bell-unread').classList.toggle('hidden', !unread);
    $('msg-unread-badge').textContent = unread;
    $('dashboard-notice-title').textContent = items[0]?.subject || 'Obavijesti';
    $('dashboard-notice-meta').textContent = unread ? 'Nepročitano: ' + unread :
        items.length ? 'Otvori sandučić' : 'Trenutno nema obavijesti';
    if ($('inbox-modal').classList.contains('hidden')) return;
    $('inbox-messages-list').innerHTML = items.map(item =>
        `<details class="p-3.5 rounded-2xl border ${personal.read?.[item.key] ? 'border-brand-border' : 'border-brand-lime/50'} bg-brand-dark"
            ${openedMessages.has(item.key) ? 'open' : ''}>
            <summary class="cursor-pointer text-xs font-bold" onclick="readMessage('${item.key}', this)">
                ${escapeHtml(item.subject)} <span class="font-normal text-brand-muted">• ${escapeHtml(item.sender)}</span>
            </summary>
            <div class="mt-2 text-xs text-gray-300 break-words">${safeMessage(item.body)}</div>
            <p class="mt-2 text-[10px] text-brand-muted">${item.createdAt ? instant(item.createdAt.toMillis()) : ''}</p>
            ${item.from && isAdmin() ? `<button class="${mutedButton}" onclick="closeInboxModal(); openMessageModal('${item.from}')">Odgovori članu</button>` : ''}
        </details>`
    ).join('') || '<p class="p-5 text-xs text-brand-muted">Trenutno nema poruka u sandučiću.</p>';
}

const openedMessages = new Set();

function readMessage(key, summary) {
    if (summary.parentElement.open) {
        openedMessages.delete(key);
        return;
    }
    openedMessages.add(key);
    if (!personal.read?.[key]) {
        act(null, () => setDoc(record('personal', user.uid), { read: { [key]: true } }, { merge: true }));
    }
}

function openInboxModal() {
    $('inbox-modal').classList.remove('hidden');
    renderNotices();
    icons();
}

function closeInboxModal() {
    $('inbox-modal').classList.add('hidden');
    openedMessages.clear();
}

function openMessageModal(recipient = '', subject = '') {
    if (!hasAccess()) return;
    const select = $('msg-recipient');
    select.replaceChildren();
    if (isAdmin()) {
        select.append(new Option('Svi odobreni članovi', 'all'));
        for (const member of state.members.filter(item => item.approved && item.id !== user.uid)) {
            select.append(new Option(member.name + ' (' + member.email + ')', member.id));
        }
        select.multiple = true;
        select.size = Math.min(5, select.options.length);
        const option = [...select.options].find(item => item.value === recipient);
        (option || select.options[0]).selected = true;
    } else {
        select.multiple = false;
        select.size = 1;
        select.append(new Option('Uprava / ' + (recipient || 'Članarine'), 'staff'));
    }
    $('msg-recipient-hint').classList.toggle('hidden', !isAdmin());
    $('msg-subject').value = subject;
    $('msg-body').replaceChildren();
    const history = isAdmin() ? sent : contacts;
    $('sent-messages-history').classList.toggle('hidden', !history.length);
    $('sent-messages-list').innerHTML = [...history].sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0))
        .slice(0, 5).map(item =>
            `<p class="text-xs text-brand-muted">${escapeHtml(item.subject)}${item.createdAt ? ' • ' + instant(item.createdAt.toMillis()) : ''}</p>`
        ).join('');
    $('message-modal').classList.remove('hidden');
    icons();
}

function sendMessage(event) {
    event.preventDefault();
    const subject = value('msg-subject');
    const editor = $('msg-body');
    act(event.submitter, async () => {
        if (!subject || !editor.textContent.trim()) throw new Error('Unesi temu i tekst poruke.');
        const body = safeMessage(editor.innerHTML);
        if (body.length > 10_000) throw new Error('Poruka je preduga.');
        const data = { subject, body, from: user.uid, createdAt: serverTimestamp() };
        if (isAdmin()) {
            const chosen = [...$('msg-recipient').selectedOptions].map(item => item.value);
            if (!chosen.length) throw new Error('Odaberi primatelja.');
            const broadcast = chosen.includes('all');
            if (broadcast && chosen.length !== 1) throw new Error('Odaberi sve članove ili pojedinačne primatelje.');
            await addDoc(coll('notifications'), { ...data, broadcast, recipients: broadcast ? [] : chosen });
        } else {
            data.subject = $('msg-recipient').selectedOptions[0].textContent + ' • ' + subject;
            if (data.subject.length > 200) throw new Error('Tema je preduga.');
            await addDoc(coll('contacts'), data);
        }
        closeMessageModal();
    }, 'Poruka je poslana.');
}

function download(filename, payload, type) {
    const url = URL.createObjectURL(new Blob([payload], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportMembersCSV() {
    if (!isAdmin()) return;
    const csvCell = value => {
        const text = String(value ?? '');
        const safe = /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
        return '"' + safe.replaceAll('"', '""') + '"';
    };
    const data = [['ID', 'Ime i prezime', 'Datum rođenja', 'OIB', 'Telefon', 'E-mail', 'Adresa',
        'Paket', 'Iznos (EUR/mj)', 'Vrijedi do', 'Status članstva']];
    for (const member of state.members) {
        data.push([memberCode(member.id), member.name, member.birth, member.oib, member.phone, member.email,
            member.address, member.package, member.price, expiration(member),
            !member.approved ? 'Čeka odobrenje' : isActive(member) ? 'Aktivno' : 'Neaktivno']);
    }
    download('crosssport-clanovi-' + day() + '.csv', '\uFEFF' + data.map(row => row.map(csvCell).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}

function exportFullBackup(button) {
    if (!isAdmin()) return;
    act(button, async () => {
        const collectionNames = ['members', 'groups', 'sessions', 'bookings', 'notifications', 'contacts', 'personal', 'settings'];
        const results = await Promise.all(collectionNames.map(name => getDocs(coll(name))));
        const data = Object.fromEntries(results.map((snapshot, index) => [collectionNames[index], rows(snapshot)]));
        download('crosssport-evidencija-' + day() + '.json', JSON.stringify(data, null, 2), 'application/json');
    });
}

function copyRegistrationLink(button) {
    act(button, () => navigator.clipboard.writeText(new URL('?registracija=1', location.href).href), 'Poveznica je kopirana.');
}

function install() {
    $('mh-role-form').addEventListener('submit', saveMemberRole);
    $('mh-payment-form').addEventListener('submit', event => {
        event.preventDefault();
        recordPayment(event.submitter);
    });
    for (const id of ['training-editor-form', 'admin-occupancy-form', 'send-message-form']) {
        const handlers = { 'training-editor-form': saveTraining, 'admin-occupancy-form': saveOccupancy, 'send-message-form': sendMessage };
        $(id).addEventListener('submit', handlers[id]);
    }
    $('goals-form').addEventListener('submit', event => {
        event.preventDefault();
        const text = value('goal-text');
        if (text) changeGoal(-1, false, event.submitter, text).then(saved => {
            if (saved && value('goal-text') === text) $('goal-text').value = '';
        });
    });
    $('progress-form').addEventListener('input', event => { event.target.dataset.edited = 'true'; });
    $('admin-search-input').addEventListener('input', renderAdminMembers);
    $('msg-body').addEventListener('paste', event => {
        event.preventDefault();
        document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
    });
    $('login-form').reset();
    if (new URLSearchParams(location.search).has('registracija')) switchAuthTab('register');
    installAuth();
    icons();
    window.addEventListener('offline', () => {
        profileVerified = false;
        membersVerified = false;
        if (hasAccess()) {
            renderCard();
            if (isAdmin() && activeMember) renderPaymentHistory();
        }
    });
    window.addEventListener('online', () => {
        refreshProfile?.().catch(() => {});
        if (!isAdmin()) return;
        const account = user;
        getDocsFromServer(coll('members')).then(snapshot => {
            if (user === account && isAdmin() && !membersVerified) {
                receiveMembers(snapshot);
                render();
            }
        }).catch(() => {});
    });
    setInterval(() => {
        if (hasAccess()) {
            renderSchedule();
            renderCard();
            icons();
        }
    }, 60_000);
}






function navigateTo(viewName) {
    if (!hasAccess() || (viewName === "admin" && !isAdmin())) return;
    // Sakrij sve sekcije
    const views = ['dashboard', 'rezervacije', 'plan', 'napredak', 'clanstvo', 'treneri', 'o-nama', 'admin'];
    views.forEach(v => {
        const el = document.getElementById(`view-${v}`);
        if (el) el.classList.add('hidden');
    });

    // Prikaži odabranu sekciju
    const activeView = document.getElementById(`view-${viewName}`);
    if (activeView) activeView.classList.remove('hidden');

    // Ažuriraj aktivni stil u lijevom sidebaru
    document.querySelectorAll('.nav-btn').forEach(btn => {
        if (btn.dataset.nav === viewName) {
            btn.className = 'nav-btn w-full flex items-center gap-3.5 px-4 py-3 rounded-xl text-sm font-semibold transition-all bg-brand-lime text-black shadow-md shadow-brand-lime/10';
        } else if (btn.dataset.nav === 'admin') {
            btn.className = 'nav-btn w-full flex items-center gap-3.5 px-4 py-3 rounded-xl text-sm font-medium text-brand-lime/90 hover:bg-brand-card hover:text-brand-lime transition-all';
        } else {
            btn.className = 'nav-btn w-full flex items-center gap-3.5 px-4 py-3 rounded-xl text-sm font-medium text-gray-300 hover:bg-brand-card hover:text-white transition-all';
        }
    });

    // Ažuriraj aktivni stil u gornjem topbaru
    document.querySelectorAll('.topnav-btn').forEach(btn => {
        const topMap = {
            'dashboard': 'dashboard',
            'plan': 'plan',
            'rezervacije': 'rezervacije',
            'napredak': 'napredak',
            'clanstvo': 'clanstvo'
        };
        if (topMap[btn.dataset.topnav] === viewName) {
            btn.className = 'topnav-btn flex items-center gap-2 py-5 border-b-2 border-brand-lime text-white font-medium transition cursor-pointer';
        } else {
            btn.className = 'topnav-btn flex items-center gap-2 py-5 border-b-2 border-transparent text-brand-muted hover:text-white transition cursor-pointer';
        }
    });

    // Zatvori mobilni sidebar ako je otvoren
    const sidebar = document.getElementById('sidebar');
    if (!sidebar.classList.contains('-translate-x-full') && window.innerWidth < 1024) {
        toggleMobileSidebar();
    }

    icons();
}

function toggleMobileSidebar() {
    const sidebar = document.getElementById('sidebar');
    const backdrop = document.getElementById('mobile-sidebar-backdrop');
    sidebar.classList.toggle('-translate-x-full');
    backdrop.classList.toggle('hidden');
}


function renderTodayClasses() {
    const container = document.getElementById('dashboard-today-classes');
    const todayList = state.classes.filter(session => localDate.format(session.start.toMillis()) === day())

    container.innerHTML = todayList.map(cls => {
        const isFull = cls.spotsLeft === 0 && !cls.reserved;
        let badgeHtml = '';
        let btnHtml = '';

        if (cls.reserved) {
            badgeHtml = `<span class="px-2.5 py-1 rounded-lg bg-brand-lime/15 text-brand-lime text-[11px] font-semibold">Rezervirano ✓</span>`;
            btnHtml = `<button onclick="toggleReservation('${cls.id}', this)" class="px-3 py-1.5 rounded-xl bg-brand-lime text-black font-bold text-xs hover:bg-brand-limeHover transition cursor-pointer">Otkaži</button>`;
        } else if (isFull) {
            badgeHtml = `<span class="px-3 py-1 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-400 text-[11px] font-semibold">Popunjeno</span>`;
            btnHtml = ``;
        } else {
            const spotsText = cls.spotsLeft === 3 ? '3 slobodna' : `${cls.spotsLeft} slobodnih`;
            badgeHtml = `<span class="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-400 text-[11px] font-semibold">${spotsText}</span>`;
            btnHtml = `<button onclick="toggleReservation('${cls.id}', this)" class="px-3.5 py-1.5 rounded-xl bg-brand-dark hover:bg-brand-lime hover:text-black border border-brand-border text-white font-semibold text-xs transition cursor-pointer">Rezerviraj</button>`;
        }

        const timeShort = instant(cls.start.toMillis(), { hour: "2-digit", minute: "2-digit" });
        

        return `
            <div class="flex items-center justify-between p-2.5 rounded-2xl bg-brand-dark/50 border border-brand-border/60 hover:border-brand-border transition">
                <div class="flex items-center gap-3.5 min-w-0">
                    <span class="text-sm font-bold text-gray-200 w-11 shrink-0">${timeShort}</span>
                    <div class="w-9 h-9 rounded-xl bg-brand-card border border-brand-border flex items-center justify-center ${cls.iconColor} shrink-0">
                        <i data-lucide="${cls.icon}" class="w-4 h-4"></i>
                    </div>
                    <div class="truncate">
                        <div class="text-sm font-semibold text-white truncate">${escapeHtml(cls.title)}</div>
                        <div class="text-[11px] text-brand-muted">${cls.duration} • ${escapeHtml(cls.hall)}</div>
                    </div>
                </div>
                <div class="flex items-center gap-2 shrink-0 ml-2">
                    <button onclick="openCalendarModal('${cls.id}')" title="Dodaj u Google ili Apple/Outlook kalendar"
                            class="p-1.5 rounded-xl bg-brand-dark hover:bg-brand-cardHover border border-brand-border text-gray-300 hover:text-brand-lime transition cursor-pointer">
                        <i data-lucide="calendar-plus" class="w-3.5 h-3.5"></i>
                    </button>
                    ${badgeHtml}
                    ${btnHtml}
                </div>
            </div>
        `;
    }).join('') || '<p class="text-sm text-brand-muted">Nema termina za prikaz.</p>';
}

function renderFullSchedule() {
    const grid = document.getElementById('full-schedule-grid');
    const filtered = state.currentFilter === 'sve'
        ? state.classes
        : state.classes.filter(c => c.category === state.currentFilter);

    grid.innerHTML = filtered.map(cls => {
        const isFull = cls.spotsLeft === 0 && !cls.reserved;
        const cardBorder = cls.reserved ? 'border-brand-lime/60' : 'border-brand-border';

        return `
            <div class="bg-brand-card border ${cardBorder} rounded-2xl p-5 flex flex-col justify-between">
                <div>
                    <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <span class="px-3 py-1 rounded-lg bg-brand-dark text-brand-lime font-bold text-xs">${escapeHtml(cls.time)}</span>
                        </div>
                        <div class="flex items-center gap-2 shrink-0">
                            <span class="text-xs text-brand-muted">${escapeHtml(cls.hall)} • ${cls.duration}</span>
                            <button onclick="openCalendarModal('${cls.id}')" title="Spremi termin u kalendar"
                                    class="p-1.5 rounded-lg bg-brand-dark hover:bg-brand-cardHover border border-brand-border text-gray-300 hover:text-brand-lime transition cursor-pointer">
                                <i data-lucide="calendar-plus" class="w-3.5 h-3.5"></i>
                            </button>
                        </div>
                    </div>
                    <h3 class="text-lg font-bold text-white mt-3">${escapeHtml(cls.title)}</h3>
                    <p class="text-xs text-brand-muted mt-1">Trener: <span class="text-gray-300">${escapeHtml(cls.trainer)}</span></p>
                </div>

                <div class="mt-5 pt-4 border-t border-brand-border/60 flex items-center justify-between">
                    <span class="text-xs ${isFull ? 'text-rose-400 font-semibold' : 'text-emerald-400'}">
                        ${cls.reserved ? 'Tvoje mjesto je osigurano' : (isFull ? 'Nema slobodnih mjesta' : `Slobodno: ${cls.spotsLeft} / ${cls.maxSpots}`)}
                    </span>
                    <button onclick="toggleReservation('${cls.id}', this)" ${isFull ? 'disabled' : ''}
                            class="px-4 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
                                cls.reserved
                                    ? 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
                                    : isFull
                                        ? 'bg-brand-dark text-gray-600 cursor-not-allowed'
                                        : 'bg-brand-lime hover:bg-brand-limeHover text-black'
                            }">
                        ${cls.reserved ? 'Otkaži termin' : isFull ? 'Popunjeno' : 'Rezerviraj'}
                    </button>
                </div>
            </div>
        `;
    }).join('') || '<p class="text-sm text-brand-muted">Nema termina za prikaz.</p>';
}

function filterSchedule(category) {
    state.currentFilter = category;
    document.querySelectorAll('.schedule-filter-btn').forEach(btn => {
        if (btn.dataset.category === category) {
            btn.className = 'schedule-filter-btn px-4 py-2 rounded-xl text-xs font-bold bg-brand-lime text-black cursor-pointer';
        } else {
            btn.className = 'schedule-filter-btn px-4 py-2 rounded-xl text-xs font-medium bg-brand-dark text-gray-300 border border-brand-border hover:text-white cursor-pointer';
        }
    });
    renderFullSchedule();
    icons();
}

function setAdminFilter(filter) {
    state.adminFilter = filter;
    document.querySelectorAll('.admin-filter-btn').forEach(btn => {
        const isSelected = btn.dataset.adminFilter === filter;
        if (filter === 'pending' && isSelected) {
            btn.className = 'admin-filter-btn px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-400 text-black cursor-pointer';
        } else if (isSelected) {
            btn.className = 'admin-filter-btn px-3.5 py-2 rounded-xl text-xs font-bold bg-brand-lime text-black cursor-pointer';
        } else if (btn.dataset.adminFilter === 'pending') {
            btn.className = 'admin-filter-btn px-3.5 py-2 rounded-xl text-xs font-medium bg-brand-dark text-amber-300 border border-amber-500/30 hover:text-amber-200 cursor-pointer';
        } else {
            btn.className = 'admin-filter-btn px-3.5 py-2 rounded-xl text-xs font-medium bg-brand-dark text-gray-300 border border-brand-border hover:text-white cursor-pointer';
        }
    });
    renderAdminMembers();
}

function toggleAdminPropertiesMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('admin-properties-dropdown');
    if (menu) menu.classList.toggle('hidden');
}

document.addEventListener('click', (e) => {
    const menu = document.getElementById('admin-properties-dropdown');
    if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target)) {
        menu.classList.add('hidden');
    }
});

function openPdfOptionsModal() {
    const modal = document.getElementById('pdf-options-modal');
    if (modal) modal.classList.remove('hidden');
    icons();
}

function closePdfOptionsModal() {
    const modal = document.getElementById('pdf-options-modal');
    if (modal) modal.classList.add('hidden');
}

function confirmExportMembersPDF() {
    const selectedCols = [...document.querySelectorAll('.pdf-col-checkbox:checked')].map(cb => cb.value);
    if (selectedCols.length === 0) {
        showToast('Odaberite barem jedan stupac za ispis u PDF.');
        return;
    }
    closePdfOptionsModal();
    exportMembersPDF(selectedCols);
}

async function exportMembersPDF(selectedCols = ['id', 'firstName', 'lastName', 'oib', 'phone', 'package', 'price', 'status']) {
    if (!isAdmin()) return;
    if (!window.jspdf || !window.jspdf.jsPDF) {
        showToast('PDF biblioteka se još učitava, pokušajte ponovno za sekundu.');
        return;
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: selectedCols.length > 7 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();

    // Učitavanje UTF-8 fonta (Roboto) s punom podrškom za hrvatske znakove (č, ć, ž, š, đ)
    let activeFont = 'helvetica';
    let hasUnicodeFont = false;
    try {
        const toBase64 = (buf) => {
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunk = 0x8000;
            for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
            }
            return btoa(binary);
        };

        const [regRes, boldRes] = await Promise.all([
            fetch('https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.7/fonts/Roboto/Roboto-Regular.ttf'),
            fetch('https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.7/fonts/Roboto/Roboto-Medium.ttf')
        ]);

        if (regRes.ok && boldRes.ok) {
            const [regBuf, boldBuf] = await Promise.all([regRes.arrayBuffer(), boldRes.arrayBuffer()]);
            doc.addFileToVFS('Roboto-Regular.ttf', toBase64(regBuf));
            doc.addFont('Roboto-Regular.ttf', 'Roboto', 'normal');
            doc.addFileToVFS('Roboto-Bold.ttf', toBase64(boldBuf));
            doc.addFont('Roboto-Bold.ttf', 'Roboto', 'bold');
            activeFont = 'Roboto';
            hasUnicodeFont = true;
        }
    } catch (e) {
        hasUnicodeFont = false;
    }

    // Pomoćna funkcija za tekst (čuva čćžšđ ako je UTF-8 font učitan, inače sigurno pretvara bez gubitka slova)
    const txt = (val) => {
        const s = String(val ?? '-');
        if (hasUnicodeFont) return s;
        return s
            .replace(/č/g, 'c').replace(/Č/g, 'C')
            .replace(/ć/g, 'c').replace(/Ć/g, 'C')
            .replace(/ž/g, 'z').replace(/Ž/g, 'Z')
            .replace(/š/g, 's').replace(/Š/g, 'S')
            .replace(/đ/g, 'd').replace(/Đ/g, 'D');
    };

    // Minimalistički Light dizajn zaglavlja
    doc.setFillColor(250, 251, 252);
    doc.rect(0, 0, pageWidth, 42, 'F');
    doc.setDrawColor(184, 242, 39);
    doc.setLineWidth(1.2);
    doc.line(14, 38, pageWidth - 14, 38);

    doc.setTextColor(17, 24, 39);
    doc.setFont(activeFont, 'bold');
    doc.setFontSize(18);
    doc.text('CROSSSPORT DELNICE', 14, 18);

    doc.setFont(activeFont, 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 116, 139);
    doc.text(txt('Evidencija članova i članarina • Minimalistički izvještaj'), 14, 25);
    doc.text(`Datum ispisa: ${new Date().toLocaleDateString('hr-HR')}`, 14, 31);

    const paidCount = state.members.filter(isActive).length;
    const revenue = paymentTotal(state.members.flatMap(member => member.payments || []));

    doc.setFontSize(9);
    doc.setTextColor(30, 41, 59);
    doc.text(txt(`Ukupno: ${state.members.length}   |   Plaćeno: ${paidCount}   |   Neplaćeno: ${state.members.length - paidCount}   |   Prihod: ${revenue} EUR`), 14, 48);

    const colDefs = {
        id: { header: 'ID', get: m => txt(memberCode(m.id)) },
        firstName: { header: 'Ime', get: m => txt((m.name || '').trim().split(/\s+/)[0] || '-') },
        lastName: { header: 'Prezime', get: m => txt((m.name || '').trim().split(/\s+/).slice(1).join(' ') || '-') },
        oib: { header: 'OIB', get: m => txt(m.oib || '-') },
        phone: { header: 'Telefon', get: m => txt(m.phone || '-') },
        email: { header: 'E-mail', get: m => txt(m.email || '-') },
        address: { header: 'Adresa', get: m => txt(m.address || '-') },
        package: { header: 'Paket', get: m => txt(m.package || '-') },
        price: { header: 'Iznos', get: m => `${m.price} EUR` },
        validUntil: { header: 'Vrijedi do', get: m => displayDay(expiration(m)) },
        status: { header: txt('Uplata članarine'), get: m => txt(isActive(m) ? 'AKTIVNO' : 'NEAKTIVNO') }
    };

    const activeDefs = selectedCols.map(k => colDefs[k]).filter(Boolean);
    const tableHead = [activeDefs.map(d => d.header)];
    const tableRows = state.members.map(m => activeDefs.map(d => d.get(m)));

    doc.autoTable({
        startY: 54,
        head: tableHead,
        body: tableRows,
        theme: 'grid',
        styles: { font: activeFont, fontSize: 8.5, cellPadding: 3, textColor: [30, 41, 59], lineColor: [226, 232, 240] },
        headStyles: { font: activeFont, fillColor: [248, 250, 252], textColor: [15, 23, 42], fontStyle: 'bold', lineColor: [184, 242, 39], lineWidth: 0.4 },
        alternateRowStyles: { fillColor: [252, 253, 255] }
    });

    doc.save(`crosssport-evidencija-${new Date().toISOString().split('T')[0]}.pdf`);
    showToast('Minimalistički Light PDF izvještaj je preuzet!');
}

function closeCalendarModal() {
    document.getElementById('calendar-export-modal').classList.add('hidden');
}

function closeMessageModal() {
    document.getElementById('message-modal').classList.add('hidden');
}

function formatMessageText(cmd) {
    const editor = document.getElementById('msg-body');
    if (!editor) return;
    editor.focus();
    if (cmd === 'bold') document.execCommand('bold', false, null);
    if (cmd === 'italic') document.execCommand('italic', false, null);
    if (cmd === 'list') document.execCommand('insertUnorderedList', false, null);
}

let currentMsgFontSize = 13;

function changeMessageFontSize(delta) {
    const editor = document.getElementById('msg-body');
    if (!editor) return;
    currentMsgFontSize = Math.min(22, Math.max(11, currentMsgFontSize + delta));
    editor.style.fontSize = `${currentMsgFontSize}px`;
    editor.focus();
}

function toggleLinkInputBar(forceState) {
    const bar = document.getElementById('msg-link-bar');
    if (!bar) return;
    if (typeof forceState === 'boolean') {
        bar.classList.toggle('hidden', !forceState);
    } else {
        bar.classList.toggle('hidden');
    }
}

function applyMessageLink() {
    const url = document.getElementById('msg-link-url').value.trim();
    const editor = document.getElementById('msg-body');
    if (!url || !editor) return;
    editor.focus();
    if (!/^https?:\/\//i.test(url)) return showToast("Unesi poveznicu koja počinje s https:// ili http://.");
    const sel = window.getSelection();
    if (sel && sel.toString().length > 0) {
        document.execCommand('createLink', false, url);
    } else {
        document.execCommand('insertHTML', false, `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`);
    }
    document.getElementById('msg-link-url').value = '';
    toggleLinkInputBar(false);
}

function insertMessageEmoji(emoji) {
    const editor = document.getElementById('msg-body');
    if (!editor) return;
    editor.focus();
    document.execCommand('insertText', false, emoji);
}


function closeAccreditationModal() {
    document.getElementById('accreditation-modal').classList.add('hidden');
}

// ==================== TOAST PORUKE ====================
let toastTimeout;
function showToast(message) {
    const toast = document.getElementById('toast-notification');
    const msgEl = document.getElementById('toast-message');
    msgEl.textContent = message;

    toast.classList.remove('translate-y-24', 'opacity-0');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
        toast.classList.add('translate-y-24', 'opacity-0');
    }, 3500);
}

Object.assign(window, {
    switchAuthTab, logoutUser, navigateTo, toggleMobileSidebar, filterSchedule, toggleReservation,
    toggleNextForYou, openCalendarModal, closeCalendarModal, openAccreditationModal, closeAccreditationModal,
    setAdminFilter, approveMember, openMemberHistoryModal, closeMemberHistoryModal, changeMemberHistoryYear,
    saveEditedMemberDetails, recordPayment, openInboxModal, closeInboxModal, openMessageModal,
    closeMessageModal, readMessage, formatMessageText, changeMessageFontSize, toggleLinkInputBar,
    applyMessageLink, insertMessageEmoji, toggleAdminPropertiesMenu, copyRegistrationLink, exportFullBackup,
    exportMembersCSV, openPdfOptionsModal, closePdfOptionsModal, confirmExportMembersPDF,
    editTraining, showParticipants, cancelSession, changeGoal, showToast
});
install();
