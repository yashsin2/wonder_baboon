import { API_BASE_URL, getSession, logger, parseError, showMessagePopup, showSuccessModal } from "./config.js";

type Slug = "drawing_kit" | "football" | "drawing_book";
type Tab = "gifts" | "donate";

const LABELS: Record<Slug, string> = {
  drawing_kit: "Drawing kit",
  football: "Football",
  drawing_book: "Drawing book",
};
const MAX_QTY = 50;

const cart: Record<Slug, number> = { drawing_kit: 0, football: 0, drawing_book: 0 };
const prices: Record<Slug, number> = { drawing_kit: 149, football: 99, drawing_book: 99 };

const grid = document.getElementById("hpGrid");
const giftForm = document.getElementById("hpGiftForm") as HTMLFormElement | null;
const donateForm = document.getElementById("hpDonateForm") as HTMLFormElement | null;
const payBtn = document.getElementById("hpPayBtn") as HTMLButtonElement | null;
const donateBtn = document.getElementById("hpDonateBtn") as HTMLButtonElement | null;
const totalEl = document.getElementById("hpTotal");
const summaryEl = document.getElementById("hpSummaryItems");
const bar = document.getElementById("hpBar");
const barBtn = document.getElementById("hpBarBtn") as HTMLButtonElement | null;
const barCount = document.getElementById("hpBarCount");
const barTotal = document.getElementById("hpBarTotal");

const inr = (n: number): string => `₹${n.toLocaleString("en-IN")}`;
const slugs = (): Slug[] => Object.keys(cart) as Slug[];

let activeTab: Tab = "gifts";
let payBtnVisible = false;

/* ---------- Account (logged-in donors skip contact fields) ---------- */

type Account = { name: string; email: string; mobile: string };

function currentAccount(): Account | null {
  const { token, user } = getSession();
  if (!token || !user || user.role !== "user" || !user.email) return null;
  return { name: user.name || "", email: user.email, mobile: user.mobile || "" };
}

function applyAccount(form: HTMLFormElement | null): void {
  if (!form) return;
  const acc = currentAccount();
  const chip = form.querySelector<HTMLElement>("[data-account]");
  const show = (field: string, visible: boolean): void => {
    const label = form.querySelector<HTMLElement>(`[data-field="${field}"]`);
    if (label) label.hidden = !visible;
  };
  if (!acc) {
    if (chip) chip.hidden = true;
    ["name", "email", "mobile"].forEach((f) => show(f, true));
    return;
  }
  if (chip) {
    chip.hidden = false;
    const display = acc.name || acc.email.split("@")[0];
    const set = (sel: string, text: string): void => {
      const el = chip.querySelector(sel);
      if (el) el.textContent = text;
    };
    set("[data-acc-initial]", display.charAt(0).toUpperCase());
    set("[data-acc-name]", display);
    set("[data-acc-meta]", [acc.email, acc.mobile].filter(Boolean).join(" · "));
  }
  show("name", !acc.name);
  show("email", false);
  show("mobile", !acc.mobile);
}

/* ---------- Tabs ---------- */

function setTab(tab: Tab, scroll = false, updateHash = true): void {
  activeTab = tab;
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
    const on = btn.dataset.tab === tab;
    btn.setAttribute("aria-selected", String(on));
    btn.tabIndex = on ? 0 : -1;
  });
  (["gifts", "donate"] as Tab[]).forEach((id) => {
    const panel = document.getElementById(id);
    if (panel) panel.hidden = id !== tab;
  });
  if (scroll) document.querySelector(".hp-tabs-wrap")?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (updateHash) history.replaceState(null, "", `#${tab}`);
  updateBar();
}

document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
  btn.addEventListener("click", () => setTab(btn.dataset.tab as Tab));
  btn.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const next: Tab = activeTab === "gifts" ? "donate" : "gifts";
    setTab(next);
    document.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
  });
});
document.querySelectorAll<HTMLAnchorElement>("[data-tab-link]").forEach((a) => {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    setTab(a.dataset.tabLink as Tab, true);
  });
});

const moreBtn = document.getElementById("hpMoreBtn");
moreBtn?.addEventListener("click", () => {
  const more = document.getElementById("hpMore");
  const open = !more?.classList.contains("is-open");
  more?.classList.toggle("is-open", open);
  moreBtn.setAttribute("aria-expanded", String(open));
  moreBtn.textContent = open ? "Show less" : "Read more";
});

/* ---------- Cart ---------- */

function cartTotal(): number {
  return slugs().reduce((sum, slug) => sum + cart[slug] * prices[slug], 0);
}
function cartCount(): number {
  return slugs().reduce((sum, slug) => sum + cart[slug], 0);
}

function updateBar(): void {
  if (!bar) return;
  const on = activeTab === "gifts" && cartTotal() > 0 && !payBtnVisible;
  bar.classList.toggle("is-on", on);
  bar.setAttribute("aria-hidden", String(!on));
  if (barBtn) barBtn.tabIndex = on ? 0 : -1;
  document.body.classList.toggle("has-bar", on);
}

function render(): void {
  grid?.querySelectorAll<HTMLElement>(".hp-item").forEach((card) => {
    const slug = card.dataset.slug as Slug;
    const out = card.querySelector("[data-qty]");
    if (out) out.textContent = String(cart[slug]);
    card.classList.toggle("is-picked", cart[slug] > 0);
  });
  const total = cartTotal();
  const count = cartCount();
  const picked = slugs().filter((s) => cart[s] > 0);
  if (totalEl) totalEl.textContent = inr(total);
  if (summaryEl) {
    summaryEl.textContent = picked.length
      ? picked.map((s) => `${cart[s]} × ${LABELS[s]}`).join(", ")
      : "No gifts added yet";
  }
  if (payBtn) {
    payBtn.disabled = total < 1;
    payBtn.textContent = total < 1 ? "Add gifts to continue" : `Gift a smile · ${inr(total)}`;
  }
  if (barCount) barCount.textContent = `${count} ${count === 1 ? "gift" : "gifts"}`;
  if (barTotal) barTotal.textContent = inr(total);
  updateBar();
}

grid?.querySelectorAll<HTMLElement>(".hp-item").forEach((card) => {
  const slug = card.dataset.slug as Slug;
  const price = Number(card.dataset.price);
  if (price > 0) prices[slug] = price;
  card.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = cart[slug] + Number(btn.dataset.step);
      cart[slug] = Math.max(0, Math.min(MAX_QTY, next));
      const out = card.querySelector("[data-qty]");
      out?.classList.remove("is-bump");
      void (out as HTMLElement | null)?.offsetWidth;
      out?.classList.add("is-bump");
      render();
    });
  });
});

if (payBtn && "IntersectionObserver" in window) {
  new IntersectionObserver(([entry]) => {
    payBtnVisible = entry.isIntersecting;
    updateBar();
  }).observe(payBtn);
}

barBtn?.addEventListener("click", () => {
  giftForm?.scrollIntoView({ behavior: "smooth", block: "center" });
  const empty = Array.from(giftForm?.querySelectorAll<HTMLInputElement>("label:not([hidden]) input") ?? []).find(
    (i) => !i.value.trim()
  );
  if (empty) setTimeout(() => empty.focus({ preventScroll: true }), 450);
});

/* ---------- Forms ---------- */

type Contact = { name?: string; email?: string; mobile?: string };

function visibleField(form: HTMLFormElement, name: string): HTMLInputElement | HTMLTextAreaElement | null {
  const label = form.querySelector<HTMLElement>(`[data-field="${name}"]`);
  if (!label || label.hidden) return null;
  return label.querySelector("input, textarea");
}

function readContact(form: HTMLFormElement): Contact | null {
  const checks: Array<[string, (v: string) => boolean]> = [
    ["name", (v) => v.length >= 2],
    ["email", (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)],
    ["mobile", (v) => /^[6-9]\d{9}$/.test(v.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, ""))],
    ["address", (v) => v.length >= 10],
  ];
  let firstBad: HTMLElement | null = null;
  const out: Contact = {};
  for (const [name, ok] of checks) {
    const el = visibleField(form, name);
    if (!el) continue;
    const value = el.value.trim();
    const bad = !ok(value);
    el.classList.toggle("is-invalid", bad);
    if (bad && !firstBad) firstBad = el;
    if (name !== "address") out[name as keyof Contact] = value;
  }
  if (firstBad) {
    firstBad.focus();
    showMessagePopup("Please check the highlighted details.", "error");
    return null;
  }
  return out;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { token } = getSession();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE_URL}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(await parseError(res, data));
  return data as T;
}

let rzpScript: Promise<void> | null = null;
function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  if (!rzpScript) {
    rzpScript = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://checkout.razorpay.com/v1/checkout.js";
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        rzpScript = null;
        reject(new Error("Could not load the payment window. Please check your connection."));
      };
      document.head.appendChild(s);
    });
  }
  return rzpScript;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, handler: (response: unknown) => void) => void;
    };
  }
}

type OrderResponse = { order_id: string; amount: number; currency: string; key_id: string; total_inr: number };
type RzpSuccess = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };

function resetCart(): void {
  slugs().forEach((s) => (cart[s] = 0));
  render();
}

giftForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!payBtn || cartTotal() < 1) return;
  const contact = readContact(giftForm);
  if (!contact) return;
  const acc = currentAccount();
  const prefill = {
    name: contact.name || acc?.name || "",
    email: contact.email || acc?.email || "",
    contact: contact.mobile || acc?.mobile || "",
  };
  const items = Object.fromEntries(slugs().filter((s) => cart[s] > 0).map((s) => [s, cart[s]]));
  payBtn.disabled = true;
  payBtn.textContent = "Opening secure payment…";
  try {
    const [order] = await Promise.all([
      postJson<OrderResponse>("/happiness/create-order", { ...contact, items }),
      loadRazorpay(),
    ]);
    if (!window.Razorpay) throw new Error("Payment window is unavailable right now.");
    const rzp = new window.Razorpay({
      key: order.key_id,
      amount: order.amount,
      currency: order.currency,
      order_id: order.order_id,
      name: "Wonder Baboon",
      description: "The Happiness Project",
      image: `${window.location.origin}/assets/logo.png`,
      prefill,
      notes: { flow: "happiness_project" },
      theme: { color: "#b8691c" },
      handler: async (resp: RzpSuccess) => {
        try {
          await postJson("/happiness/verify", resp);
          resetCart();
          showSuccessModal(
            "Thank you for the smile!",
            `Your gift of ${inr(order.total_inr)} is confirmed. We've emailed you a thank-you note and will share the story once it reaches a child.`,
            "Wonderful"
          );
        } catch (err) {
          logger.error("happiness verify failed", err);
          showMessagePopup(
            `Payment received but verification failed. Please contact us with ref ${resp.razorpay_payment_id}.`,
            "error"
          );
          render();
        }
      },
      modal: { ondismiss: () => render() },
    });
    rzp.on("payment.failed", () => {
      showMessagePopup("Payment didn't go through. Please try again.", "error");
      render();
    });
    rzp.open();
  } catch (err) {
    logger.error("happiness order failed", err);
    showMessagePopup(err instanceof Error ? err.message : "Could not start the payment.", "error");
    render();
  }
});

donateForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!donateBtn) return;
  const contact = readContact(donateForm);
  if (!contact) return;
  const address = (donateForm.elements.namedItem("address") as HTMLTextAreaElement).value.trim();
  donateBtn.disabled = true;
  donateBtn.textContent = "Submitting…";
  try {
    await postJson("/happiness/donate-toys", { ...contact, address });
    donateForm.reset();
    prefillGuest(donateForm);
    showSuccessModal(
      "Thank you!",
      "We've got your pickup request and emailed you the details. Our team will call you soon to collect the toys.",
      "Great!"
    );
  } catch (err) {
    showMessagePopup(err instanceof Error ? err.message : "Could not submit. Please try again.", "error");
  } finally {
    donateBtn.disabled = false;
    donateBtn.textContent = "Request pickup";
  }
});

function prefillGuest(form: HTMLFormElement | null): void {
  const { user } = getSession();
  if (!form || !user) return;
  (["name", "email", "mobile"] as const).forEach((f) => {
    const el = form.elements.namedItem(f) as HTMLInputElement | null;
    const v = user[f];
    if (el && v && !el.value) el.value = v;
  });
}

/* ---------- Scroll effects ---------- */

const reveals = document.querySelectorAll<HTMLElement>(".hp-reveal");
if ("IntersectionObserver" in window) {
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        io.unobserve(entry.target);
      });
    },
    { rootMargin: "0px 0px -8% 0px" }
  );
  reveals.forEach((el) => io.observe(el));
} else {
  reveals.forEach((el) => el.classList.add("is-visible"));
}

let scrollTick = false;
function onScroll(): void {
  if (scrollTick) return;
  scrollTick = true;
  requestAnimationFrame(() => {
    const y = window.scrollY;
    document.body.classList.toggle("hp-scrolled", y > 40);
    const veil = Math.min(1, y / (window.innerHeight * 0.6));
    document.body.style.setProperty("--hp-veil", veil.toFixed(2));
    scrollTick = false;
  });
}
window.addEventListener("scroll", onScroll, { passive: true });
onScroll();

document.querySelector<HTMLAnchorElement>(".hp-scroll-cue")?.addEventListener("click", (e) => {
  e.preventDefault();
  document.getElementById("hpIntro")?.scrollIntoView({ behavior: "smooth", block: "start" });
});

applyAccount(giftForm);
applyAccount(donateForm);
prefillGuest(giftForm);
prefillGuest(donateForm);
setTab(location.hash === "#donate" ? "donate" : "gifts", false, false);
render();
