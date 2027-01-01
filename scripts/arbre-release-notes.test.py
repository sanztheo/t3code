import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "arbre_release_notes", Path(__file__).with_name("arbre-release-notes.py")
)
notes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notes)


class ReleaseNotesTest(unittest.TestCase):
    def test_conflict_resolution_does_not_repeat_an_already_shipped_fork_note(self):
        with patch.object(notes, "run", side_effect=[
            "old\t123\tAuthor\tfix(web): remove split view",
            "new\t456\tAuthor\tfix(web): show totals\nrebased\t123\tAuthor\tfix(web): remove split view",
        ]):
            self.assertEqual(
                list(notes.fork_changes_since("base", "old", "main", "new")),
                [("new", "fix(web): show totals")],
            )

    def test_a_change_undone_before_the_build_is_not_announced_as_build_194_did(self):
        reland = ("e", "feat: agents can see usage limits (#66900)")
        fix = ("c", "fix(web): undo keeps the caret (#66700)")
        kept = ("d", "revert: keep agent feedback in Labs and off by default (#59831)")
        self.assertEqual(
            list(notes.without_reverted([
                reland,
                ("b", "revert: agents can see usage limits when you allow it (#66778) (#66815)"),
                fix,
                ("a", "feat: agents can see usage limits when you allow it (#66778)"),
                kept,
            ])),
            [reland, fix, kept],
        )
        shipped = ("a", "feat(web): files (#1)")
        self.assertEqual(
            list(notes.without_reverted([
                ("c", 'Revert "revert: files (#1) (#2)" (#3)'), ("b", "revert: files (#1) (#2)"), shipped,
            ])),
            [shipped],
        )

    def test_leaving_out_every_change_is_not_reported_as_no_change(self):
        self.assertEqual(notes.translated_highlights('["", ""]', 2), notes.UNTRANSLATED)

    def test_visible_changes_come_before_the_server_fixes_build_179_offered(self):
        selected = notes.select_changes([
            *(f"fix(server): repair {index}" for index in range(20)),
            "fix(desktop): copying an image on Wayland no longer makes later pastes stale (#64792)",
            "fix(web): typing no longer stutters while unsent drafts hold screenshots (#65463)",
        ])
        self.assertEqual(
            selected[0], "fix(web): typing no longer stutters while unsent drafts hold screenshots (#65463)"
        )
        self.assertFalse(any("Wayland" in subject for subject in selected))

    def test_server_fixes_show_only_without_a_visible_change(self):
        server = ["fix(server): repair 1", "fix(server): repair 2"]
        visible = ["feat(server): add an agent", "fix(web): a", "fix(clients,server): b"]
        self.assertEqual(notes.select_changes(server + visible), visible)
        self.assertEqual(notes.select_changes(server), server)

    def test_publishes_at_most_seven_of_the_translated_sources(self):
        lines = [f"Le fil numéro {index} reste ouvert." for index in range(notes.MAX_SOURCES)]
        self.assertEqual(len(notes.format_highlights(lines, notes.MAX_SOURCES).splitlines()), 7)

    def test_internal_changes_can_be_omitted_without_losing_desktop_notes(self):
        self.assertEqual(
            notes.format_highlights(["", "Le fil reste ouvert.", ""], 3),
            "- Le fil reste ouvert.",
        )

    def test_rejects_the_structured_commit_titles_published_in_build_33(self):
        with self.assertRaises(ValueError):
            notes.format_highlights([
                '{"notes officielles": "feat(web): copy a chat table as PNG (#43435)"}'
            ], 1)

    def test_rejects_english_titles_and_build_metadata(self):
        for line in [
            "fix(web): keep a moved draft in its new workspace (#43865)",
            "Les fichiers keep their old names.",
            "Les changements du build arbre: 1234567 sont disponibles.",
        ]:
            with self.subTest(line=line), self.assertRaises(ValueError):
                notes.format_highlights([line], 1)

    def test_formats_french_user_notes(self):
        self.assertEqual(
            notes.format_highlights(["Vous pouvez copier un tableau en image."], 1),
            "- Vous pouvez copier un tableau en image.",
        )
        self.assertEqual(notes.format_highlights([], 0), notes.NO_CHANGES)

    def test_rejects_repeated_or_extra_translations_from_build_34(self):
        line = "La commande /compact respecte l’historique du fil."
        with self.assertRaises(ValueError):
            notes.format_highlights([line] * 4, 4)
        with self.assertRaises(ValueError):
            notes.format_highlights([line], 2)

    def test_a_rejected_translation_points_to_the_changelog_instead_of_blocking(self):
        self.assertEqual(
            notes.translated_highlights('["keep the internal note"][end of text]', 1),
            notes.UNTRANSLATED,
        )
        self.assertEqual(notes.translated_highlights("not json", 1), notes.UNTRANSLATED)
        self.assertEqual(
            notes.translated_highlights('["Vous pouvez copier un tableau en image."]', 1),
            "- Vous pouvez copier un tableau en image.",
        )

    def test_one_rejected_line_no_longer_discards_the_valid_ones(self):
        self.assertEqual(
            notes.translated_highlights(
                '["Vous pouvez copier un tableau en image.", "Les fichiers keep their names."]', 2
            ),
            "- Vous pouvez copier un tableau en image.",
        )

    def test_keeps_the_verb_first_lines_build_55_dropped(self):
        self.assertEqual(
            notes.translated_highlights(
                '["ignorer la notification de surcharge depuis la barre latérale", '
                '"t3_thread_import ramène une conversation", '
                '"supporter --github-token dans t3 update"][end of text]',
                3,
            ),
            "- Ignorer la notification de surcharge depuis la barre latérale.",
        )

    def test_rejects_the_english_and_imperative_lines_build_56_published(self):
        for line in [
            "Single-file test runs only set up the file's own project.",
            "Gardez les détails du modèle d'utilisation sur la même fenêtre.",
            "Vérifiez la signature complète gzip avant d'ouvrir une archive.",
            "Collé un fichier Codeberg, téléchargez et alimentez les liens pour cloner le repository.",
        ]:
            with self.subTest(line=line):
                self.assertFalse(notes.valid_highlight(line))
        self.assertTrue(notes.valid_highlight("Les heures d'utilisation restent distinctes."))
        self.assertTrue(notes.valid_highlight("Le curseur reste à sa place quand vous changez de conversation."))
        self.assertFalse(notes.desktop_subject("perf(test): single-file test runs (#45941)"))

    def test_rejects_the_chinese_lines_build_204_published(self):
        for line in [
            "ChatGPT连接建议切换到Codex命令行界面.",
            "Status.t3.codes提供Slack和饲料阅读器的更新源.",
            "Shift+上箭头选择消息中第一个带有复选框的行.",
            "Prevent sidebar Select All from highlighting everything.",
        ]:
            with self.subTest(line=line):
                self.assertFalse(notes.valid_highlight(line))
        self.assertTrue(notes.valid_highlight("L’icône n’a plus de cadre gris."))
        self.assertFalse(notes.desktop_subject("feat(status): a feed for Slack (#67667)"))

    def test_translation_sources_have_no_commit_wrapper_or_example(self):
        self.assertEqual(
            notes.translation_sources(["fix(web): [Bug Hunter] keep the draft (#1)"], ""),
            ["keep the draft"],
        )
        self.assertEqual(
            notes.translation_sources(["fix(web): keep numbered lists (#44318)"], ""),
            ["keep numbered lists"],
        )
        self.assertEqual(
            notes.translation_sources([], "- **Files.** Download files.\n- **Mobile.** Change fonts."),
            ["Files. Download files."],
        )

    def test_grok_build_keeps_its_name_which_build_214_translated_as_construction(self):
        self.assertEqual(
            notes.translation_sources(["feat(cursor): show and control Grok Build goals (#70578)"], ""),
            ["show and control Grok goals"],
        )
        self.assertEqual(
            notes.translated_highlights('["Les agents Grok posent des questions."]', 1),
            "- Les agents Grok Build posent des questions.",
        )

    def test_authored_fork_notes_survive_a_full_upstream_summary(self):
        note = "Une conversation peut toujours avoir sa propre fenêtre."
        summary = "\n".join(f"- Nouveauté {i}." for i in range(7))
        lines = notes.combine_notes([note], summary).splitlines()
        self.assertEqual(lines, [f"- {note}", *summary.splitlines()[:6]])
        self.assertEqual(notes.combine_notes([note], notes.NO_CHANGES), f"- {note}")
        self.assertEqual(notes.combine_notes([], summary), summary)

    def test_limits_sources_and_prioritizes_features(self):
        changes = [f"fix(web): correction {index}" for index in range(10)]
        changes += ["feat(web): download files", changes[0]]
        selected = notes.select_changes(changes)
        self.assertEqual(len(selected), notes.MAX_SOURCES)
        self.assertEqual(selected[0], "feat(web): download files")
        self.assertEqual(len(selected), len(set(selected)))

    def test_fork_publisher_maintenance_is_not_a_desktop_feature(self):
        self.assertFalse(notes.desktop_subject("arbre: improve release notes", fork=True))
        self.assertFalse(notes.desktop_subject("fix(release): repair launch check"))
        self.assertFalse(notes.desktop_subject("feat(mobile): change fonts"))

    def test_skips_other_surfaces_and_internal_packages(self):
        for subject in (
            "feat(mobile-nitro): model picker folds older models (#49312)",
            "feat(marketing): show Muse Code on the homepage (#49127)",
            "feat(infra): seal Alchemy state secrets with AWS KMS (#56763)",
            "feat(effect-acp): update ACP v1 bindings to schema-v1.35.0 (#46397)",
            "fix(task-cache): add-writer no longer fails",
            "fix(skills): launch-video staging finds Chrome for Testing builds (#49623)",
        ):
            self.assertFalse(notes.desktop_subject(subject), subject)
        self.assertTrue(notes.desktop_subject("fix(web,mobile): memory warning names the machine first"))


if __name__ == "__main__":
    unittest.main()
