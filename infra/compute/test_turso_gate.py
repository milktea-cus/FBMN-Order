import copy
import unittest
import gate
import turso_gate
from test_gate import ENV, EVENT, SHA, HEAD

class TursoGateTests(unittest.TestCase):
    def owner(self, body):
        event = copy.deepcopy(EVENT)
        actor = {"login": turso_gate.OWNER, "id": int(turso_gate.OWNER_ID), "type": "User"}
        event["comment"]["body"] = body
        event["comment"]["user"] = actor
        event["sender"] = actor
        env = {**ENV, "GITHUB_ACTOR": turso_gate.OWNER, "GITHUB_ACTOR_ID": turso_gate.OWNER_ID}
        return env, event

    def test_exact_owner_commands(self):
        self.assertEqual(turso_gate.authorize(*self.owner("/turso inspect " + SHA))[0], "inspect")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-price-access " + SHA + " backup-confirmed"))[0], "migrate-price-access")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso verify-price-access " + SHA))[0], "verify-price-access")
        for cmd in ["/turso migrate-price-access " + SHA, "/turso migrate-price-access " + HEAD + " backup-confirmed", "/turso verify-price-access " + HEAD]:
            with self.assertRaises(RuntimeError):
                turso_gate.authorize(*self.owner(cmd))
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-packs " + SHA + " backup-confirmed"))[0], "migrate-packs")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso verify-packs " + SHA))[0], "verify-packs")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-home " + SHA + " backup-confirmed"))[0], "migrate-home")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso verify-home " + SHA))[0], "verify-home")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso verify-intake " + SHA))[0], "verify-intake")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso verify-sales-polish " + SHA))[0], "verify-sales-polish")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-sales-polish " + SHA + " backup-confirmed"))[0], "migrate-sales-polish")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso verify-contact " + SHA))[0], "verify-contact")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-contact " + SHA + " backup-confirmed"))[0], "migrate-contact")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso initialize " + SHA + " backup-confirmed"))[0],
                         "initialize")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso initialize-empty " + SHA))[0], "initialize-empty")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-catalog " + SHA + " backup-confirmed"))[0], "migrate-catalog")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-ordering " + SHA + " backup-confirmed"))[0], "migrate-ordering")
        self.assertEqual(turso_gate.authorize(*self.owner("/turso migrate-intake " + SHA + " backup-confirmed"))[0], "migrate-intake")
        for body in ["/turso migrate-packs " + SHA, "/turso migrate-packs " + HEAD + " backup-confirmed", "/turso verify-packs " + HEAD, "/turso migrate-home " + SHA, "/turso migrate-home " + HEAD + " backup-confirmed", "/turso verify-home " + HEAD, "/turso migrate-sales-polish " + SHA, "/turso migrate-sales-polish " + HEAD + " backup-confirmed", "/turso verify-sales-polish " + HEAD, "/turso migrate-direct-sales " + SHA + " backup-confirmed", "/turso verify-direct-sales " + SHA, "/turso migrate-direct-sales " + SHA, "/turso migrate-direct-sales " + HEAD + " backup-confirmed", "/turso verify-direct-sales " + HEAD, "/turso migrate-contact " + SHA, "/turso migrate-contact " + HEAD + " backup-confirmed", "/turso verify-contact " + HEAD, "/turso verify-intake " + HEAD, "/turso verify-intake " + SHA + " extra", "/turso migrate-intake " + SHA, "/turso migrate-intake " + SHA + " provider-recovery", "/turso migrate-intake " + HEAD + " backup-confirmed", "/turso migrate-ordering " + SHA, "/turso migrate-ordering " + HEAD + " backup-confirmed","/turso migrate-catalog " + SHA, "/turso migrate-catalog " + HEAD + " backup-confirmed",
                     "/turso inspect", "/turso initialize " + SHA,
                     "/turso initialize-empty " + HEAD, "/turso initialize-empty " + SHA + " extra",
                     "/turso initialize " + HEAD + " backup-confirmed",
                     "/turso initialize " + SHA + " backup-confirmed\n",
                     "/deploy production " + SHA]:
            with self.subTest(body=body), self.assertRaises(RuntimeError):
                turso_gate.authorize(*self.owner(body))

    def test_initial_catalog_owner_commands(self):
        for command, mode in [
            ("/turso audit-catalog " + SHA, "audit-catalog"),
            ("/turso check-catalog " + SHA, "check-catalog"),
            ("/turso seed-catalog " + SHA + " backup-confirmed", "seed-catalog"),
        ]:
            env, event = self.owner(command)
            self.assertEqual(turso_gate.authorize(env, event)[0], mode)
            with self.assertRaises(RuntimeError):
                turso_gate.authorize({**env, "GITHUB_ACTOR_ID": "1"}, event)
            with self.assertRaises(RuntimeError):
                turso_gate.authorize({**env, "GITHUB_RUN_ATTEMPT": "2"}, event)
        for body in ["/turso audit-catalog " + HEAD,
                     "/turso audit-catalog " + SHA + " extra",
                     "/turso seed-catalog " + SHA,
                     "/turso seed-catalog " + HEAD + " backup-confirmed",
                     "/turso seed-catalog " + SHA + " backup-confirmed\n",
                     "/turso check-catalog " + HEAD,
                     "/turso check-catalog " + SHA + " extra"]:
            with self.assertRaises(RuntimeError):
                turso_gate.authorize(*self.owner(body))

    def test_ordering_empty_recovery_requires_separate_mode(self):
        cmd = "/turso migrate-ordering " + SHA + " verify-empty-recovery"
        env, event = self.owner(cmd)
        self.assertEqual(turso_gate.authorize(env, event)[0], "migrate-ordering-empty-recovery")
        for body in ["/turso migrate-ordering " + HEAD + " verify-empty-recovery",
                     cmd + "\n", cmd + " backup-confirmed",
                     "/turso migrate-ordering " + SHA + " no-backup-accepted",
                     "/turso initialize " + SHA + " verify-empty-recovery",
                     "/turso migrate-catalog " + SHA + " verify-empty-recovery"]:
            with self.subTest(body=body), self.assertRaises(RuntimeError):
                turso_gate.authorize(*self.owner(body))
        for modified in [{**env, "GITHUB_ACTOR_ID": "1"},
                         {**env, "GITHUB_RUN_ATTEMPT": "2"}]:
            with self.assertRaises(RuntimeError):
                turso_gate.authorize(modified, event)

    def test_provider_recovery_is_exact_owner_only(self):
        cmd = "/turso migrate-ordering " + SHA + " provider-recovery"
        env, event = self.owner(cmd)
        self.assertEqual(turso_gate.authorize(env, event)[0], "migrate-ordering-provider-recovery")
        for body in [cmd + "\n", "/turso migrate-ordering " + HEAD + " provider-recovery",
                     "/turso migrate-catalog " + SHA + " provider-recovery", "/turso initialize " + SHA + " provider-recovery"]:
            with self.subTest(body=body), self.assertRaises(RuntimeError):
                turso_gate.authorize(*self.owner(body))
        with self.assertRaises(RuntimeError):
            turso_gate.authorize({**env, "GITHUB_ACTOR_ID": "1"}, event)
        with self.assertRaises(RuntimeError):
            turso_gate.authorize({**env, "GITHUB_RUN_ATTEMPT": "2"}, event)

    def test_packaging_regroup_requires_exact_owner_and_provider_recovery(self):
        cmd = "/turso regroup-packaging " + SHA + " provider-recovery"
        env, event = self.owner(cmd)
        self.assertEqual(turso_gate.authorize(env, event)[0], "regroup-packaging")
        for body in [cmd + "\n", "/turso regroup-packaging " + HEAD + " provider-recovery",
                     "/turso regroup-packaging " + SHA, "/turso regroup-packaging " + SHA + " backup-confirmed"]:
            with self.subTest(body=body), self.assertRaises(RuntimeError):
                turso_gate.authorize(*self.owner(body))
        for modified in [{**env, "GITHUB_ACTOR_ID": "1"}, {**env, "GITHUB_RUN_ATTEMPT": "2"}]:
            with self.assertRaises(RuntimeError):
                turso_gate.authorize(modified, event)

    def test_reject_other_actor_and_rerun(self):
        e = copy.deepcopy(EVENT)
        e["comment"]["body"] = "/turso inspect " + SHA
        with self.assertRaises(RuntimeError):
            turso_gate.authorize(ENV, e)
        env, event = self.owner("/turso inspect " + SHA)
        with self.assertRaises(RuntimeError):
            turso_gate.authorize({**env, "GITHUB_RUN_ATTEMPT": "2"}, event)

    def test_deploy_gate_does_not_accept_turso_commands(self):
        env, event = self.owner("/turso inspect " + SHA)
        with self.assertRaises(RuntimeError):
            gate.event_authorization(env, event)
