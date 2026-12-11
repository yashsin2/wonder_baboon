import hashlib
import hmac
import logging
import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple

from config import OTP_RATE_LIMIT_SECONDS, OTP_TTL_SECONDS
from services.email_service import email_service
from services.mongo_service import mongo_service

logger = logging.getLogger(__name__)

MAX_OTP_ATTEMPTS = 5
# Per destination inbox, whatever IP the requests come from: stops email-bombing a victim and caps
# how many fresh codes (x5 guesses each) an attacker can burn through per hour on one account.
MAX_EMAILS_PER_HOUR = 5
_sent: dict = defaultdict(deque)
_sent_lock = threading.Lock()


def _inbox_quota_ok(target: str) -> bool:
  now = time.monotonic()
  key = (target or "").strip().lower()
  with _sent_lock:
    if len(_sent) > 50000:
      for k in [k for k, v in _sent.items() if not v or v[-1] < now - 3600]:
        _sent.pop(k, None)
    hits = _sent[key]
    while hits and hits[0] < now - 3600:
      hits.popleft()
    if len(hits) >= MAX_EMAILS_PER_HOUR:
      return False
    hits.append(now)
    return True


def _hash_code(code: str, salt: str) -> str:
  return hashlib.sha256(f"{salt}:{code}".encode("utf-8")).hexdigest()


class OtpService:
  def request(self, user_email: str, kind: str, new_value: str) -> Tuple[bool, str]:
    """Generate an OTP, persist it, and email it.

    kind: "email" | "mobile" | "signup" | "reset"
    For kind=email/signup -> OTP is sent to new_value (the new/signup email)
    For kind=mobile/reset -> OTP is sent to user_email (the existing account email)
    Returns (ok, message). Never returns the OTP.
    """
    if kind not in {"email", "mobile", "signup", "reset"}:
      return False, "invalid kind"

    now = datetime.now(timezone.utc)
    recent = mongo_service.find_latest_otp(user_email, kind)
    if recent and (now - recent["createdAt"].replace(tzinfo=timezone.utc)).total_seconds() < OTP_RATE_LIMIT_SECONDS:
      remaining = OTP_RATE_LIMIT_SECONDS - int(
        (now - recent["createdAt"].replace(tzinfo=timezone.utc)).total_seconds()
      )
      logger.info("OTP rate-limited for %s/%s (retry in %ss)", user_email, kind, remaining)
      return False, f"please wait {remaining}s before requesting another code"

    target_inbox = new_value if kind in ("email", "signup") else user_email
    if not _inbox_quota_ok(target_inbox) or not _inbox_quota_ok(f"acct:{user_email}:{kind}"):
      logger.warning("OTP hourly cap reached for %s/%s", user_email, kind)
      return False, "too many codes requested; please wait before trying again"

    code = f"{secrets.randbelow(1_000_000):06d}"
    salt = secrets.token_hex(8)
    expires_at = now + timedelta(seconds=OTP_TTL_SECONDS)

    target = new_value if kind in ("email", "signup") else user_email
    subject = "Your Wonder Baboon verification code"
    body = (
      f"Hi,\n\nYour verification code is: {code}\n\n"
      f"This code expires in {OTP_TTL_SECONDS // 60} minutes.\n"
      f"If you didn't request this, you can safely ignore it.\n\n— Wonder Baboon"
    )
    ok, send_err = email_service.send(target, subject, body)
    if not ok:
      logger.error("OTP for %s/%s not saved — email send failed", user_email, kind)
      return False, send_err or "could not send verification email; try again later"

    mongo_service.save_otp(
      {
        "userEmail": user_email,
        "kind": kind,
        "newValue": new_value,
        "codeHash": _hash_code(code, salt),
        "salt": salt,
        "attempts": 0,
        "createdAt": now,
        "expiresAt": expires_at,
        "consumed": False,
      }
    )

    logger.info("OTP issued for %s/%s -> %s", user_email, kind, target)
    return True, "verification code sent"

  def notify_existing_account(self, email: str) -> None:
    """Someone tried to sign up with an email that already has an account: tell the owner
    (rate-limited like codes), without revealing anything to the person who asked."""
    if not _inbox_quota_ok(email):
      return
    body = (
      "Hi,\n\nSomeone (hopefully you) tried to create a Wonder Baboon account with this email, "
      "but you already have one.\n\nJust log in — or use 'Forgot password' if you can't remember it. "
      "If this wasn't you, you can ignore this email; your account is unchanged.\n\n— Wonder Baboon"
    )
    # Sent inline (not in the background) so this path takes as long as sending a real code —
    # otherwise response time alone would reveal which emails are registered.
    email_service.send(email, "You already have a Wonder Baboon account", body)

  def verify(self, user_email: str, kind: str, code: str) -> Optional[str]:
    """Returns new_value to apply if valid, else None."""
    now = datetime.now(timezone.utc)
    otp = mongo_service.find_latest_otp(user_email, kind)
    if not otp:
      logger.info("No OTP record for %s/%s", user_email, kind)
      return None
    if otp.get("consumed"):
      logger.info("OTP already consumed for %s/%s", user_email, kind)
      return None
    expires = otp["expiresAt"]
    if expires.tzinfo is None:
      expires = expires.replace(tzinfo=timezone.utc)
    if expires < now:
      logger.info("OTP expired for %s/%s", user_email, kind)
      return None
    if otp.get("attempts", 0) >= MAX_OTP_ATTEMPTS or not mongo_service.reserve_otp_attempt(otp["_id"], MAX_OTP_ATTEMPTS):
      logger.warning("OTP attempt limit reached for %s/%s", user_email, kind)
      return None

    expected = _hash_code(str(code).strip(), otp["salt"])
    if not hmac.compare_digest(expected, otp["codeHash"]):
      logger.info("OTP mismatch for %s/%s", user_email, kind)
      return None

    if not mongo_service.consume_otp_once(otp["_id"]):
      logger.info("OTP already consumed (race) for %s/%s", user_email, kind)
      return None
    logger.info("OTP verified for %s/%s", user_email, kind)
    return otp.get("newValue")


otp_service = OtpService()
