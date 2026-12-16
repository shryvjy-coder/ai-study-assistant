"""Pre-beta server smoke tests for StudyAI account, privacy, and deployment APIs."""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

with tempfile.TemporaryDirectory(prefix="studyai-prebeta-") as temp_dir:
    os.environ["SECRET_KEY"] = "ci-private-beta-secret-key-0123456789abcdef"
    os.environ["FLASK_DEBUG"] = "0"
    os.environ["COOKIE_SECURE"] = "0"
    os.environ["TRUST_PROXY"] = "0"
    os.environ["BETA_ACCESS_CODE"] = "beta-test-code"
    using_postgres = bool(os.environ.get("DATABASE_URL", "").strip())
    if using_postgres:
        os.environ.pop("DATABASE_PATH", None)
    else:
        os.environ["DATABASE_PATH"] = str(Path(temp_dir) / "studyai.sqlite")

    from app import app, social_login  # noqa: E402
    from database import db  # noqa: E402

    client = app.test_client()
    checks = 0

    def check(condition: bool, message: str) -> None:
        global checks
        assert condition, message
        checks += 1
        print("PASS", message)

    me = client.get("/api/auth/me")
    me_json = me.get_json()
    check(me.status_code == 200 and me_json["registration_mode"] == "invite",
          "invite-only registration mode is advertised")
    check("noindex" in me.headers.get("X-Robots-Tag", ""),
          "invite-only beta sends noindex response header")
    check(me.headers.get("X-Content-Type-Options") == "nosniff"
          and me.headers.get("X-Frame-Options") == "SAMEORIGIN"
          and me.headers.get("Referrer-Policy") == "strict-origin-when-cross-origin",
          "core security response headers are present")
    check("geolocation=()" in me.headers.get("Permissions-Policy", "")
          and "camera=()" in me.headers.get("Permissions-Policy", "")
          and "microphone=()" in me.headers.get("Permissions-Policy", ""),
          "browser permissions policy disables unused sensitive capabilities")

    privacy = client.get("/privacy")
    check(privacy.status_code == 200 and b"Privacy" in privacy.data,
          "Privacy and Data page is available before sign-in")

    missing = client.post("/api/auth/register", json={
        "email": "beta@example.test",
        "password": "local-test-only-42",
        "name": "Beta Tester",
    })
    check(missing.status_code == 403, "registration rejects a missing beta access code")

    wrong = client.post("/api/auth/register", json={
        "email": "beta@example.test",
        "password": "local-test-only-42",
        "name": "Beta Tester",
        "access_code": "wrong-code",
    })
    check(wrong.status_code == 403, "registration rejects an incorrect beta access code")

    oauth_blocked = False
    try:
        social_login("google", "new-oauth@example.test", "new-oauth-sub", "New OAuth")
    except ValueError:
        oauth_blocked = True
    check(oauth_blocked, "invite mode blocks brand-new OAuth account creation")

    created = client.post("/api/auth/register", json={
        "email": "beta@example.test",
        "password": "local-test-only-42",
        "name": "Beta Tester",
        "access_code": "beta-test-code",
    })
    check(created.status_code == 200 and created.get_json()["user"]["email"] == "beta@example.test",
          "registration accepts the correct beta access code")

    beta_user_id = created.get_json()["user"]["id"]

    def reject_unknown_identity(provider, email, subject):
        try:
            social_login(provider, email, subject, "Synthetic OAuth Test")
        except ValueError:
            return True
        return False

    check(reject_unknown_identity("google", "beta@example.test", "unknown-google-sub"),
          "unknown OAuth identity cannot implicitly attach to an existing account")
    # The policy is independent of invite mode.
    os.environ.pop("BETA_ACCESS_CODE")
    try:
        check(reject_unknown_identity("google", "new-oauth@example.test", "new-public-sub"),
              "new OAuth account enrollment is disabled until a safe flow exists")
        check(reject_unknown_identity("microsoft", "beta@example.test", "unknown-microsoft-sub"),
              "unknown OAuth identity cannot attach outside invite mode")
    finally:
        os.environ["BETA_ACCESS_CODE"] = "beta-test-code"

    with db() as conn:
        identity_count = conn.execute(
            "SELECT COUNT(*) AS total FROM oauth_identities WHERE user_id=?", (beta_user_id,)
        ).fetchone()["total"]
        check(identity_count == 0, "rejected OAuth attempts do not persist identities")
        # Seed a synthetic previously enrolled identity; never use a real account.
        conn.execute(
            "INSERT INTO oauth_identities(user_id,provider,provider_sub,created_at) VALUES(?,?,?,?)",
            (beta_user_id, "google", "existing-beta-google-sub", 1),
        )
    linked_user = social_login("google", "beta@example.test", "existing-beta-google-sub", "Beta Tester")
    check(linked_user == beta_user_id, "previously linked OAuth identity still signs into its owner")
    check(reject_unknown_identity("google", "beta@example.test", "another-google-sub"),
          "existing provider link does not authorize a different provider identity")

    empty_state = client.get("/api/state").get_json()
    check(empty_state["has_state"] is False, "new beta account starts without cloud state")

    saved = client.put("/api/state", json={"state": {
        "theme": "dark",
        "productPrefs": {"pathway": "SAT", "dailyMinutes": 40},
        "activeStudySession": None,
    }})
    check(saved.status_code == 200, "signed-in account can save cloud study state")

    restored = client.get("/api/state").get_json()
    check(restored["has_state"] is True and restored["state"]["theme"] == "dark",
          "saved cloud state round-trips")

    report = client.post("/api/question-reports", json={
        "source": "pre-beta-test",
        "category": "format",
        "question_text": "Fixture question",
        "details": "Automated pre-beta report",
        "page": "#practice",
    })
    check(report.status_code == 200 and report.get_json().get("report_id"),
          "question reporting persists a bounded report")

    bad_report = client.post("/api/question-reports", json={
        "source": "pre-beta-test",
        "category": "not-a-category",
        "question_text": "Fixture question",
    })
    check(bad_report.status_code == 400, "question reporting rejects invalid categories")

    blocked = client.post(
        "/api/question-reports",
        headers={"Origin": "https://attacker.example"},
        json={"source": "test", "category": "format", "question_text": "Blocked"},
    )
    check(blocked.status_code == 403, "state-changing API blocks cross-origin requests")

    exported = client.get("/api/account/export")
    exported_json = exported.get_json()
    check(exported.status_code == 200 and exported_json["state"]["theme"] == "dark",
          "account export contains synced study state")
    check(len(exported_json["question_reports"]) == 1,
          "account export contains the user's question reports")

    logout = client.post("/api/auth/logout")
    check(logout.status_code == 200, "account can sign out")
    check(client.get("/api/state").status_code == 401, "signed-out account cannot read cloud state")

    login = client.post("/api/auth/login", json={
        "email": "beta@example.test",
        "password": "local-test-only-42",
    })
    check(login.status_code == 200, "existing beta account can sign back in")

    wrong_delete = client.delete("/api/account", json={"confirm": "NO"})
    check(wrong_delete.status_code == 400, "account deletion requires explicit DELETE confirmation")

    deleted = client.delete("/api/account", json={"confirm": "DELETE"})
    check(deleted.status_code == 200, "account deletion succeeds with explicit confirmation")

    after_delete = client.post("/api/auth/login", json={
        "email": "beta@example.test",
        "password": "local-test-only-42",
    })
    check(after_delete.status_code == 401, "deleted account can no longer sign in")

    health = client.get("/api/health")
    health_json = health.get_json()
    expected_backend = "postgresql" if using_postgres else "sqlite"
    check(health.status_code == 200 and health_json["database"] == "ready"
          and health_json["backend"] == expected_backend,
          f"health endpoint confirms {expected_backend} database readiness")

    repo_root = REPO_ROOT
    blueprint = (repo_root / "render-private-beta.yaml").read_text(encoding="utf-8")
    procfile = (repo_root / "Procfile").read_text(encoding="utf-8")
    check("numInstances: 1" in blueprint and "--workers 1" in blueprint,
          "Render beta keeps one service instance and one Gunicorn worker during the first beta")
    check("DATABASE_URL" in blueprint and "DATABASE_PATH" not in blueprint and "\n    disk:" not in blueprint,
          "Render beta uses PostgreSQL DATABASE_URL without a SQLite disk")
    check("--workers 1" in procfile, "Procfile keeps one worker while rate limiting is process-local")

    preflight_env = os.environ.copy()
    preflight_env.update({
        "SECRET_KEY": "0123456789012345678901234567890123456789",
        "FLASK_DEBUG": "0",
        "COOKIE_SECURE": "1",
        "TRUST_PROXY": "1",
        "DATABASE_URL": "postgresql://user:password@ep-studyai-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
        "BETA_ACCESS_CODE": "beta-test-code",
        "GEMINI_API_KEY": "ci-placeholder",
        "STUDYAI_AI_DAILY_TEXT_LIMIT": "60",
        "STUDYAI_AI_DAILY_AUDIO_LIMIT": "10",
    })
    preflight = subprocess.run(
        [sys.executable, str(repo_root / "production_preflight.py")],
        cwd=repo_root,
        env=preflight_env,
        capture_output=True,
        text=True,
        check=False,
    )
    check(preflight.returncode == 0 and "READY:" in preflight.stdout,
          "production preflight accepts the intended private-beta environment")

    print("TOTAL", checks, "pre-beta server checks passed")
