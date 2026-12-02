import { collectExtraTravelers, extraTravelerBlocksHtml, wireExtraTravelerMobiles } from "./booking-form.js";
import {
  API_BASE_URL,
  Booking,
  clearSession,
  createWbModal,
  getSession,
  handleExpiredSession,
  isUpcomingTravelDate,
  logger,
  parseError,
  saveSession,
  showMessagePopup,
  showSuccessModal,
  TripStay,
  updateHeaderAuth,
} from "./config.js";
import { getItineraryHtml } from "./trip-itineraries.js";
import { payRemainingBalance } from "./razorpay-checkout.js";

interface ProfileResponse {
  name: string;
  email: string;
  mobile: string;
}

interface BookingsResponse {
  bookings: Booking[];
}

type Page = "upcoming" | "previous" | "settings";

const page = (document.body.dataset.page || "") as Page | "";

function authHeaders(): Record<string, string> {
  const { token } = getSession();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { token } = getSession();
  const headers = {
    "Content-Type": "application/json",
    ...authHeaders(),
    ...(init.headers as Record<string, string> | undefined),
  };
  const response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });
  if (token) handleExpiredSession(response);
  return response;
}

function loginPrompt(message: string): string {
  return `
    <div class="route-empty">
      <p>${message}</p>
      <a href="/auth" class="route-empty-cta">Login or sign up</a>
    </div>`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Populated when bookings list is loaded; used for detail modal */
const bookingDetailById = new Map<string, Booking>();

function bookingTravelersDisplay(b: Booking): string[] {
  if (Array.isArray(b.travelers) && b.travelers.length) {
    return b.travelers.map((n) => String(n));
  }
  const out: string[] = [];
  if (b.fullName) out.push(String(b.fullName));
  const rec = b as unknown as Record<string, unknown>;
  for (let i = 2; i <= 20; i++) {
    const v = rec[`traveler${i}`];
    if (v) out.push(String(v));
  }
  return out;
}

function bookingItineraryHtmlBody(booking: Booking): string {
  const fromDb = (booking.itineraryHtml || "").trim();
  return fromDb || getItineraryHtml(String(booking.travelDestination ?? ""), "") || "";
}

function openBookingItineraryModal(dest: string, html: string): void {
  if (!html) return;
  createWbModal(`Itinerary · ${escapeHtml(dest)}`, `<div class="wb-modal-body-scroll itinerary-modal-body">${html}</div>`, {
    wide: true,
    tall: true,
  });
}

function userCanAddMembers(booking: Booking): boolean {
  return booking.payment !== "paid";
}

function openBookingDetailModal(booking: Booking, options?: { allowAddMembers?: boolean }): void {
  const allowAddMembers =
    (options?.allowAddMembers ?? false) && booking.viewerRole !== "companion" && userCanAddMembers(booking);
  const dest = escapeHtml(String(booking.travelDestination ?? ""));
  const pay =
    booking.payment === "paid"
      ? "Fully paid"
      : booking.payment === "advance_paid"
        ? "Advance paid"
        : "Pending payment";
  const tripBadge =
    booking.tripType === "defined_trip"
      ? `<span class="badge defined">Packaged trip</span>`
      : `<span class="badge planned">Planned trip</span>`;
  const names = bookingTravelersDisplay(booking);
  const travelersHtml =
    names.length > 0
      ? `<ol class="booking-detail-travelers">${names.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ol>`
      : `<p class="muted">No traveler list on file for this booking.</p>`;
  const companionNote =
    booking.viewerRole === "companion"
      ? `<p class="booking-companion-note">You're travelling on this trip — ${escapeHtml(booking.fullName || "your friend")} booked it for the group.</p>`
      : "";
  const itineraryHtml = bookingItineraryHtmlBody(booking);
  const itineraryBtn = itineraryHtml
    ? `<button type="button" class="booking-action" id="bookingItineraryBtn"><span aria-hidden="true">📋</span>Itinerary</button>`
    : "";
  const maxAdd = Math.max(0, 20 - Number(booking.numberOfPeople || 1));
  const addMembersBtn =
    allowAddMembers && maxAdd > 0
      ? `<button type="button" class="booking-action" id="bookingAddMembersBtn"><span aria-hidden="true">➕</span>Add travelers</button>`
      : "";
  const balanceDue = Number(booking.balanceDueInr ?? 0);
  const payBalanceBtn =
    booking.payment === "advance_paid" && balanceDue > 0
      ? `<button type="button" class="booking-action booking-action--primary" id="bookingPayBalanceBtn">Pay remaining balance · ₹${balanceDue.toLocaleString("en-IN")}</button>`
      : "";
  const stays = Array.isArray(booking.stays) ? booking.stays : [];
  const driverName = String(booking.driverName ?? "");
  const driverPhone = String(booking.driverPhone ?? "");
  const stayMapBtn =
    stays.length > 0 || driverPhone
      ? `<button type="button" class="booking-action" id="bookingStayMapBtn"><span aria-hidden="true">🗺️</span>Stays &amp; driver</button>`
      : "";
  const secondaryActions = [itineraryBtn, stayMapBtn, addMembersBtn].filter(Boolean);
  const actionsFooter =
    payBalanceBtn || secondaryActions.length
      ? `<div class="booking-detail-actions booking-detail-actions--n${secondaryActions.length}">${payBalanceBtn}${secondaryActions.join("")}</div>`
      : "";

  const wrap = document.createElement("div");
  wrap.className = "wb-modal";
  wrap.innerHTML = `
    <div class="wb-modal-card wb-modal-card--wide wb-modal-card--tall booking-detail-shell">
      <div class="wb-modal-head">
        <h3>Your trip · ${dest}</h3>
        <button type="button" class="wb-modal-close" aria-label="Close">&times;</button>
      </div>
      <div class="wb-modal-body-scroll booking-detail-body">
        <div class="booking-detail-chips">${tripBadge}<span class="booking-detail-pay">${escapeHtml(pay)}</span></div>
        <div class="booking-detail-grid">
          <div>
            <div class="booking-detail-row"><span class="k">Travel date</span><span class="v">${escapeHtml(
              new Date(booking.dateOfTravel).toLocaleDateString()
            )}</span></div>
            <div class="booking-detail-row"><span class="k">Travelers</span><span class="v">${booking.numberOfPeople}</span></div>
            <div class="booking-detail-row"><span class="k">Booked on</span><span class="v">${escapeHtml(
              new Date(booking.createdAt).toLocaleDateString()
            )}</span></div>
            ${
              booking.packageTotalInr != null
                ? `<div class="booking-detail-row"><span class="k">Package total</span><span class="v">₹${Number(booking.packageTotalInr).toLocaleString("en-IN")}</span></div>`
                : ""
            }
            ${
              booking.advancePaymentInr != null && bookingHasPayment(booking)
                ? `<div class="booking-detail-row"><span class="k">Advance paid</span><span class="v">₹${Number(booking.advancePaymentInr).toLocaleString("en-IN")}</span></div>`
                : ""
            }
            ${
              booking.balanceDueInr != null && bookingHasPayment(booking)
                ? `<div class="booking-detail-row"><span class="k">Balance due</span><span class="v">₹${Number(booking.balanceDueInr).toLocaleString("en-IN")}</span></div>`
                : ""
            }
          </div>
          <div>
            <div class="booking-detail-row"><span class="k">Contact</span><span class="v">${escapeHtml(
              String(booking.mobile ?? "—")
            )}</span></div>
            <div class="booking-detail-row"><span class="k">Email</span><span class="v">${escapeHtml(
              String(booking.email ?? "—")
            )}</span></div>
            ${
              booking.tripId
                ? `<div class="booking-detail-row"><span class="k">Trip ID</span><span class="v">${escapeHtml(
                    String(booking.tripId)
                  )}</span></div>`
                : ""
            }
          </div>
        </div>
        ${companionNote}
        <div class="booking-detail-names-block">
          <h4>Traveler names</h4>
          ${travelersHtml}
        </div>
      </div>
      ${actionsFooter}
    </div>`;
  document.body.appendChild(wrap);
  const close = (): void => wrap.remove();
  wrap.querySelector(".wb-modal-close")?.addEventListener("click", close);
  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) close();
  });
  wrap.querySelector("#bookingAddMembersBtn")?.addEventListener("click", () => {
    close();
    openAddMembersModal(booking);
  });
  wrap.querySelector("#bookingPayBalanceBtn")?.addEventListener("click", (e) => {
    void handlePayBalanceClick(e.currentTarget as HTMLButtonElement, booking, close);
  });
  wrap.querySelector("#bookingStayMapBtn")?.addEventListener("click", () => {
    openStayMapModal(String(booking.travelDestination ?? ""), stays, driverName, driverPhone);
  });
  wrap.querySelector("#bookingItineraryBtn")?.addEventListener("click", () => {
    openBookingItineraryModal(String(booking.travelDestination ?? ""), itineraryHtml);
  });
}

async function handlePayBalanceClick(
  btn: HTMLButtonElement,
  booking: Booking,
  closeModal: () => void
): Promise<void> {
  const { token, user } = getSession();
  if (!token || !user) {
    showMessagePopup("Log in to pay the remaining balance.", "error");
    return;
  }
  const prevLabel = btn.textContent || "Pay remaining balance";
  btn.disabled = true;
  btn.textContent = "Opening payment…";
  try {
    const result = await payRemainingBalance(
      booking._id,
      token,
      { name: user.name, email: user.email, mobile: user.mobile },
      String(booking.travelDestination ?? "your trip"),
      {
        onAwaitingPayment: () => {
          btn.textContent = "Waiting for payment…";
        },
      }
    );
    closeModal();
    showSuccessModal(result.payment === "paid" ? "Fully paid" : "Payment received", result.message);
    if (page === "upcoming") await mountBookingsPage("upcoming");
  } catch (error) {
    showMessagePopup(error instanceof Error ? error.message : "Payment could not be completed", "error");
    btn.disabled = false;
    btn.textContent = prevLabel;
  }
}

function formatPhoneDisplay(raw: string): string {
  const digits = (raw || "").replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) return escapeHtml(raw || "—");
  return `${digits.slice(0, 5)} ${digits.slice(5)}`;
}

function telHref(raw: string): string {
  const digits = (raw || "").replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? `tel:+91${digits}` : "#";
}

/** Tapping a home shows only that stay's own details — the driver is a separate bus stop,
 * since one driver covers the whole journey rather than belonging to any single stay. */
function stayDetailCardHtml(stay: TripStay): string {
  const rows: string[] = [];
  if (stay.location) {
    rows.push(`<div class="stay-detail-row"><span class="k">📍 Place</span><span class="v">${escapeHtml(stay.location)}</span></div>`);
  }
  rows.push(
    `<div class="stay-detail-row"><span class="k">🏨 Stay owner${stay.owner_name ? ` · ${escapeHtml(stay.owner_name)}` : ""}</span><span class="v"><a href="${telHref(stay.owner_phone)}">${formatPhoneDisplay(stay.owner_phone)}</a></span></div>`
  );
  return `
    <div class="stay-detail-card">
      <h4>${escapeHtml(stay.day_label)} · ${escapeHtml(stay.stay_name)}</h4>
      ${rows.join("")}
    </div>`;
}

function driverDetailCardHtml(driverName: string, driverPhone: string): string {
  return `
    <div class="stay-detail-card">
      <h4>🚌 Your driver, for the whole journey</h4>
      <div class="stay-detail-row"><span class="k">🚗 Driver${driverName ? ` · ${escapeHtml(driverName)}` : ""}</span><span class="v"><a href="${telHref(driverPhone)}">${formatPhoneDisplay(driverPhone)}</a></span></div>
    </div>`;
}

type MapPoint = { x: number; y: number };

/** Positions for the "N homes along a wavy road" map, fitted to the width actually available.
 * The road is a continuous sine wave, so it always passes exactly through every home and every
 * bus midpoint between them. Wide screens run it left→right; when the homes would be cramped,
 * it turns and winds top→bottom instead, so it never needs sideways scrolling on a phone.
 * `needsBus` guarantees at least one bus even with 0 or 1 homes, so the driver is always reachable. */
function stayMapLayout(
  stopCount: number,
  needsBus: boolean,
  availWidth: number,
): { width: number; height: number; points: MapPoint[]; busPoints: MapPoint[]; pathD: string } {
  const n = Math.max(stopCount, needsBus ? 2 : 1);
  const segs = n - 1;
  const avail = Math.max(200, Math.floor(availWidth));
  const pad = 56;
  const minStep = 110;
  const horizontal = segs === 0 || avail - pad * 2 >= segs * minStep;

  let width: number;
  let height: number;
  let at: (t: number) => MapPoint;
  if (horizontal) {
    const step = segs ? Math.min(170, (avail - pad * 2) / segs) : 0;
    width = avail;
    height = 220;
    const startX = (avail - step * segs) / 2;
    at = (t) => ({ x: startX + t * step, y: 110 + 44 * Math.sin(t * 1.15 + 0.3) });
  } else {
    const step = 130;
    width = avail;
    height = pad * 2 + step * segs;
    const amp = Math.min(70, avail / 2 - 64);
    at = (t) => ({ x: avail / 2 + amp * Math.sin(t * 1.15 + 0.3), y: pad + t * step });
  }

  const points = Array.from({ length: stopCount }, (_, i) => at(i));
  const busPoints = needsBus ? Array.from({ length: Math.max(1, segs) }, (_, i) => at(i + 0.5)) : [];
  const samples: string[] = [];
  const steps = Math.max(1, segs * 24);
  for (let s = 0; s <= steps; s++) {
    const p = at((segs * s) / steps);
    samples.push(`${s === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`);
  }
  return { width, height, points, busPoints, pathD: samples.join(" ") };
}

function stayMapCanvasHtml(stays: TripStay[], hasDriver: boolean, availWidth: number): string {
  const { width, height, points, busPoints, pathD } = stayMapLayout(stays.length, hasDriver, availWidth);
  const homes = stays
    .map((stay, i) => {
      const p = points[i];
      return `
      <button type="button" class="stay-map-stop" style="left:${p.x.toFixed(1)}px;top:${p.y.toFixed(1)}px" data-stop="${i}" aria-label="${escapeHtml(stay.day_label)}: ${escapeHtml(stay.stay_name)}">
        <span class="stay-map-stop-icon" aria-hidden="true">🏠</span>
        <span class="stay-map-stop-label">${escapeHtml(stay.day_label)}</span>
      </button>`;
    })
    .join("");
  const buses = hasDriver
    ? busPoints
        .map(
          (p, i) => `
      <button type="button" class="stay-map-bus" style="left:${p.x.toFixed(1)}px;top:${p.y.toFixed(1)}px" data-bus="${i}" aria-label="Driver contact for the journey">
        <span class="stay-map-bus-icon" aria-hidden="true">🚌</span>
      </button>`
        )
        .join("")
    : "";
  return `
    <div class="stay-map-canvas" style="width:${width}px;height:${height}px">
      <svg class="stay-map-road" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
        <path d="${pathD}" fill="none" stroke="rgba(30, 20, 8, 0.55)" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${pathD}" fill="none" stroke="#fff3d1" stroke-width="4" stroke-dasharray="10 8" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      ${homes}
      ${buses}
    </div>`;
}

function openStayMapModal(
  destLabel: string,
  stays: TripStay[],
  driverName: string,
  driverPhone: string,
): void {
  document.getElementById("stayMapModal")?.remove();
  const hasDriver = Boolean(driverPhone);

  const wrap = document.createElement("div");
  wrap.id = "stayMapModal";
  wrap.className = "wb-modal";
  wrap.innerHTML = `
    <div class="wb-modal-card wb-modal-card--wide wb-modal-card--tall stay-map-shell">
      <div class="wb-modal-head">
        <h3>The road to ${escapeHtml(destLabel)}</h3>
        <button type="button" class="wb-modal-close" aria-label="Close">&times;</button>
      </div>
      <div class="wb-modal-body-scroll">
        <p class="stay-map-hint">Tap a 🏠 home for its stay details${hasDriver ? ", or the 🚌 bus for your driver" : ""}.</p>
        <div class="stay-map-scroll"></div>
        <div id="stayMapDetail" class="stay-map-detail" aria-live="polite">
          <p class="stay-map-detail-empty">Tap a stop on the map to see its details here.</p>
        </div>
      </div>
    </div>`;
  document.body.appendChild(wrap);

  const mapEl = wrap.querySelector(".stay-map-scroll") as HTMLElement;
  const detailEl = wrap.querySelector("#stayMapDetail") as HTMLElement;
  let active = "";

  const select = (key: string): void => {
    active = key;
    mapEl.querySelectorAll("[data-stop], [data-bus]").forEach((b) => b.classList.remove("is-active"));
    if (key.startsWith("bus")) {
      mapEl.querySelector(`[data-bus="${key.slice(3)}"]`)?.classList.add("is-active");
      detailEl.innerHTML = driverDetailCardHtml(driverName, driverPhone);
    } else {
      const stay = stays[Number(key)];
      if (!stay) return;
      mapEl.querySelector(`[data-stop="${key}"]`)?.classList.add("is-active");
      detailEl.innerHTML = stayDetailCardHtml(stay);
    }
  };

  let lastWidth = -1;
  const render = (): void => {
    const width = Math.floor(mapEl.clientWidth - 20);
    if (width <= 0 || width === lastWidth) return;
    lastWidth = width;
    mapEl.innerHTML = stayMapCanvasHtml(stays, hasDriver, width);
    if (active) {
      const el = active.startsWith("bus")
        ? mapEl.querySelector(`[data-bus="${active.slice(3)}"]`)
        : mapEl.querySelector(`[data-stop="${active}"]`);
      el?.classList.add("is-active");
    }
  };

  mapEl.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-stop], [data-bus]");
    if (!btn) return;
    const bus = btn.getAttribute("data-bus");
    select(bus !== null ? `bus${bus}` : String(btn.getAttribute("data-stop")));
  });

  render();
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => render()) : null;
  ro?.observe(mapEl);
  const onResize = (): void => render();
  if (!ro) window.addEventListener("resize", onResize);

  const close = (): void => {
    ro?.disconnect();
    window.removeEventListener("resize", onResize);
    wrap.remove();
  };
  wrap.querySelector(".wb-modal-close")?.addEventListener("click", close);
  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) close();
  });

  // Exactly one thing to tap — skip straight to its details.
  if (stays.length === 1 && !hasDriver) select("0");
  else if (stays.length === 0 && hasDriver) select("bus0");
}

function openAddMembersModal(booking: Booking): void {
  if (!userCanAddMembers(booking)) {
    showMessagePopup(
      "This booking is fully paid. Contact Wonder Baboon if you need to add more travelers.",
      "error"
    );
    return;
  }
  const current = Number(booking.numberOfPeople || 1);
  const maxAdd = Math.max(0, 20 - current);
  if (maxAdd <= 0) {
    showMessagePopup("Maximum 20 travelers per booking.", "error");
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "wb-modal";
  wrap.innerHTML = `
    <div class="wb-modal-card">
      <div class="wb-modal-head">
        <h3>Add travelers</h3>
        <button type="button" class="wb-modal-close" aria-label="Close">&times;</button>
      </div>
      <p class="muted">Currently ${current} traveler(s). You can add up to ${maxAdd} more. We'll email you an updated payment summary.</p>
      <form id="userAddMembersForm">
        <label>How many to add?</label>
        <input id="userAddCount" type="number" min="1" max="${maxAdd}" value="1" required />
        <div id="userAddNames"></div>
        <div class="wb-modal-actions">
          <button type="button" class="wb-cancel" id="userAddCancel">Cancel</button>
          <button type="submit" class="wb-primary">Add & update total</button>
        </div>
      </form>
    </div>`;
  document.body.appendChild(wrap);

  const namesEl = wrap.querySelector("#userAddNames") as HTMLElement;
  const countEl = wrap.querySelector("#userAddCount") as HTMLInputElement;
  const syncNames = (): void => {
    const n = Math.min(maxAdd, Math.max(1, Number(countEl.value) || 1));
    namesEl.innerHTML = extraTravelerBlocksHtml(n).replace(/Traveler (\d+)/g, (_, k) => `Traveler ${Number(k) + current - 1}`);
    wireExtraTravelerMobiles(namesEl);
  };
  syncNames();
  countEl.addEventListener("input", syncNames);

  const close = (): void => wrap.remove();
  wrap.querySelector(".wb-modal-close")?.addEventListener("click", close);
  wrap.querySelector("#userAddCancel")?.addEventListener("click", close);
  wrap.addEventListener("click", (e) => {
    if (e.target === wrap) close();
  });

  wrap.querySelector("#userAddMembersForm")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const { contacts, error } = collectExtraTravelers(namesEl, namesEl.querySelectorAll("[data-extra-block]").length);
    if (error) {
      showMessagePopup(error, "error");
      return;
    }
    try {
      const res = await apiFetch(`/user/bookings/${encodeURIComponent(booking._id)}/members`, {
        method: "PATCH",
        body: JSON.stringify({ additional_contacts: contacts }),
      });
      if (!res.ok) throw new Error(await parseError(res));
      close();
      showSuccessModal(
        "Travelers added",
        "Your tribe size was updated. Check your email for the new payment breakdown."
      );
      if (page === "upcoming") await mountBookingsPage("upcoming");
    } catch (error) {
      showMessagePopup(error instanceof Error ? error.message : "Could not add travelers", "error");
    }
  });
}

function bookingHasPayment(booking: Booking): boolean {
  return booking.payment === "paid" || booking.payment === "advance_paid";
}

function upcomingPaymentNote(booking: Booking): string {
  if (booking.payment === "paid") {
    return `<p class="route-booking-payment route-booking-payment--confirmed">Fully paid — you're all set.</p>`;
  }
  if (booking.payment === "advance_paid") {
    return `<p class="route-booking-payment route-booking-payment--confirmed">Advance received — balance due before travel.</p>`;
  }
  return `<p class="route-booking-payment route-booking-payment--pending">Your booking will be confirmed after advance payment.</p>`;
}

function renderBookingsToList(
  target: HTMLElement,
  items: Booking[],
  emptyMsg: string,
  options?: { showPaymentNote?: boolean; emptyNeonPrevious?: boolean }
): void {
  const showPaymentNote = options?.showPaymentNote ?? false;
  const neonPrevious = options?.emptyNeonPrevious ?? false;
  if (!items.length) {
    if (neonPrevious) {
      const msg = escapeHtml(emptyMsg);
      target.innerHTML = `<div class="route-empty route-empty--previous-neon" role="status"><span class="route-empty-neon-text">${msg}</span></div>`;
      return;
    }
    target.innerHTML = `<div class="route-empty"><p>${escapeHtml(emptyMsg)}</p></div>`;
    return;
  }
  target.innerHTML = items
    .map((b) => {
      const dest = escapeHtml(String(b.travelDestination ?? ""));
      const bid = escapeHtml(String(b._id ?? ""));
      const paymentBlock = showPaymentNote ? upcomingPaymentNote(b) : "";
      return `
      <article class="route-booking route-booking--interactive" data-booking-id="${bid}" role="button" tabindex="0" aria-label="View booking details for ${dest}">
        <header>
          <h3>${dest}</h3>
          <span class="badge ${b.tripType === "defined_trip" ? "defined" : "planned"}">
            ${b.tripType === "defined_trip" ? "Trip" : "Planned"}
          </span>
        </header>
        <ul class="route-booking-meta">
          <li>📅 <strong>${new Date(b.dateOfTravel).toLocaleDateString()}</strong></li>
          <li>👥 ${b.numberOfPeople} traveler${b.numberOfPeople > 1 ? "s" : ""}</li>
          <li>🕒 Booked ${new Date(b.createdAt).toLocaleDateString()}</li>
        </ul>
        ${paymentBlock}
      </article>`;
    })
    .join("");
}

async function mountBookingsPage(kind: "upcoming" | "previous"): Promise<void> {
  const list = document.getElementById(kind === "upcoming" ? "upcomingList" : "previousList");
  if (!list) return;
  const { token, user } = getSession();
  if (!token || !user) {
    list.innerHTML = loginPrompt(
      kind === "upcoming" ? "Log in to see your trips." : "Log in to see your previous travels."
    );
    return;
  }
  list.innerHTML =
    kind === "previous"
      ? `<div class="route-loading route-loading--previous" aria-live="polite">Loading…</div>`
      : `<div class="route-empty"><p>Loading…</p></div>`;
  try {
    const res = await apiFetch("/user/bookings");
    const data = (await res.json()) as BookingsResponse & { detail?: string };
    if (!res.ok) throw new Error(await parseError(res, data));
    const filtered =
      kind === "upcoming"
        ? data.bookings.filter((b) => isUpcomingTravelDate(b.dateOfTravel))
        : data.bookings.filter((b) => !isUpcomingTravelDate(b.dateOfTravel));
    bookingDetailById.clear();
    filtered.forEach((b) => bookingDetailById.set(b._id, b));
    renderBookingsToList(
      list,
      filtered,
      kind === "upcoming" ? "No trips booked yet. Find one on the home page." : "no previous travel yet.",
      { showPaymentNote: kind === "upcoming", emptyNeonPrevious: kind === "previous" }
    );
  } catch (error) {
    logger.error("mountBookingsPage", error);
    list.innerHTML = `<div class="route-empty"><p>${escapeHtml(error instanceof Error ? error.message : "Failed to load bookings")}</p></div>`;
  }
}

function settingsForm(profile: ProfileResponse): string {
  return `
    <div class="route-card">
      <div class="up-setting">
        <label>Full name</label>
        <div class="up-row">
          <input id="settingName" type="text" value="${escapeHtml(profile.name || "")}" />
          <button id="saveName" type="button" class="up-btn">Save</button>
        </div>
      </div>
      <div class="up-setting">
        <label>Email</label>
        <div class="up-row">
          <input id="settingEmail" type="email" value="${escapeHtml(profile.email || "")}" />
          <button id="changeEmail" type="button" class="up-btn">Change</button>
        </div>
        <small class="muted">An OTP will be sent to the new email.</small>
      </div>
      <div class="up-setting">
        <label>Mobile</label>
        <div class="up-row">
          <input id="settingMobile" type="tel" value="${escapeHtml(profile.mobile || "")}" />
          <button id="changeMobile" type="button" class="up-btn">Change</button>
        </div>
        <small class="muted">An OTP will be sent to your registered email.</small>
      </div>
      <button id="signOut" type="button" class="up-btn-danger">Sign out</button>
    </div>`;
}

async function mountSettingsPage(): Promise<void> {
  const body = document.getElementById("settingsBody");
  if (!body) return;
  const { token, user } = getSession();
  if (!token || !user) {
    body.innerHTML = loginPrompt("Log in to edit your profile.");
    return;
  }
  body.innerHTML = `<div class="route-empty"><p>Loading…</p></div>`;
  try {
    const res = await apiFetch("/user/profile");
    const profile = (await res.json()) as ProfileResponse & { detail?: string };
    if (!res.ok) throw new Error(await parseError(res, profile));
    body.innerHTML = settingsForm(profile);
    document.getElementById("saveName")?.addEventListener("click", () => void saveName());
    document.getElementById("changeEmail")?.addEventListener("click", () => void startChangeEmail());
    document.getElementById("changeMobile")?.addEventListener("click", () => void startChangeMobile());
    document.getElementById("signOut")?.addEventListener("click", () => {
      clearSession();
      window.location.href = "/";
    });
  } catch (error) {
    logger.error("mountSettingsPage", error);
    body.innerHTML = `<div class="route-empty"><p>${escapeHtml(error instanceof Error ? error.message : "Failed to load profile")}</p></div>`;
  }
}

async function saveName(): Promise<void> {
  const name = (document.getElementById("settingName") as HTMLInputElement).value.trim();
  if (!name) {
    showMessagePopup("Name cannot be empty", "error");
    return;
  }
  try {
    const res = await apiFetch("/user/profile", { method: "PATCH", body: JSON.stringify({ name }) });
    if (!res.ok) throw new Error(await parseError(res));
    const session = getSession();
    if (session.token && session.user) saveSession(session.token, { ...session.user, name });
    document.getElementById("logoGreeting")!.textContent = `Hi, ${name}`;
    showSuccessModal("Name updated", "Your profile name has been changed.");
  } catch (error) {
    showMessagePopup(error instanceof Error ? error.message : "Failed to update name", "error");
  }
}

async function startChangeEmail(): Promise<void> {
  const newEmail = (document.getElementById("settingEmail") as HTMLInputElement).value.trim();
  if (!newEmail) return showMessagePopup("Enter a new email", "error");
  try {
    const res = await apiFetch("/user/profile/email-otp/request", {
      method: "POST",
      body: JSON.stringify({ new_email: newEmail }),
    });
    if (!res.ok) throw new Error(await parseError(res));
    promptOtp("email", newEmail);
  } catch (error) {
    showMessagePopup(error instanceof Error ? error.message : "Failed to request OTP", "error");
  }
}

async function startChangeMobile(): Promise<void> {
  const newMobile = (document.getElementById("settingMobile") as HTMLInputElement).value.trim();
  if (!newMobile) return showMessagePopup("Enter a new mobile", "error");
  try {
    const res = await apiFetch("/user/profile/mobile-otp/request", {
      method: "POST",
      body: JSON.stringify({ new_mobile: newMobile }),
    });
    if (!res.ok) throw new Error(await parseError(res));
    promptOtp("mobile", newMobile);
  } catch (error) {
    showMessagePopup(error instanceof Error ? error.message : "Failed to request OTP", "error");
  }
}

function promptOtp(kind: "email" | "mobile", newValue: string): void {
  document.getElementById("otpModal")?.remove();
  const wrap = document.createElement("div");
  wrap.id = "otpModal";
  wrap.className = "wb-modal";
  wrap.innerHTML = `
    <div class="wb-modal-card">
      <h3>Enter verification code</h3>
      <p class="muted">We sent a 6-digit code to ${kind === "email" ? `<strong>${escapeHtml(newValue)}</strong>` : "your registered email"}.</p>
      <input id="otpCodeInput" class="otp-input" inputmode="numeric" maxlength="6" placeholder="••••••" />
      <div class="wb-modal-actions">
        <button id="otpCancel" type="button" class="wb-cancel">Cancel</button>
        <button id="otpSubmit" type="button" class="wb-primary">Verify</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  (wrap.querySelector("#otpCodeInput") as HTMLInputElement).focus();
  wrap.querySelector("#otpCancel")?.addEventListener("click", () => wrap.remove());
  wrap.querySelector("#otpSubmit")?.addEventListener("click", async () => {
    const code = (wrap.querySelector("#otpCodeInput") as HTMLInputElement).value.trim();
    if (!/^\d{4,10}$/.test(code)) return showMessagePopup("Enter the numeric code", "error");
    try {
      const path = kind === "email" ? "/user/profile/email-otp/verify" : "/user/profile/mobile-otp/verify";
      const res = await apiFetch(path, { method: "POST", body: JSON.stringify({ code }) });
      const data = (await res.json()) as {
        detail?: string;
        token?: string;
        user?: { name?: string; email?: string };
      };
      if (!res.ok) throw new Error(await parseError(res, data));
      if (kind === "email" && data.token && data.user) {
        saveSession(data.token, { name: data.user.name, email: data.user.email, role: "user" });
        showSuccessModal("Email updated", "Your account email has been changed.");
      } else if (kind === "mobile") {
        showSuccessModal("Mobile updated", "Your mobile number has been changed.");
      }
      wrap.remove();
      await mountSettingsPage();
    } catch (error) {
      showMessagePopup(error instanceof Error ? error.message : "Verification failed", "error");
    }
  });
}

function syncRouteHeroHeaderGap(): void {
  const kind = document.body.dataset.page || "";
  if (kind !== "upcoming" && kind !== "previous") return;
  const header = document.querySelector<HTMLElement>(".site-header");
  const apply = (): void => {
    const h = header?.offsetHeight ?? 76;
    document.documentElement.style.setProperty("--wb-route-hero-header-gap", `${h}px`);
  };
  apply();
  window.addEventListener("resize", apply);
  if (header && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(apply);
    ro.observe(header);
  }
}

function registerBookingCardInteraction(): void {
  const handler = (event: MouseEvent): void => {
    const article = (event.target as HTMLElement).closest("[data-booking-id]");
    if (!article) return;
    const id = article.getAttribute("data-booking-id");
    if (!id || !bookingDetailById.has(id)) return;
    event.preventDefault();
    openBookingDetailModal(bookingDetailById.get(id)!, { allowAddMembers: page === "upcoming" });
  };
  document.getElementById("upcomingList")?.addEventListener("click", handler);
  document.getElementById("previousList")?.addEventListener("click", handler);
}

document.addEventListener("DOMContentLoaded", () => {
  updateHeaderAuth();
  syncRouteHeroHeaderGap();
  registerBookingCardInteraction();
  if (page === "upcoming") void mountBookingsPage("upcoming");
  else if (page === "previous") void mountBookingsPage("previous");
  else if (page === "settings") void mountSettingsPage();
});
