from __future__ import annotations

import asyncio
import os
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI

import app.main as main
from app.core.config import Settings


class BackgroundJobsTests(TestCase):
    def test_environment_can_disable_background_jobs(self) -> None:
        with patch.dict(os.environ, {"BACKGROUND_JOBS_ENABLED": "false"}):
            settings = Settings(_env_file=None)
        self.assertFalse(settings.BACKGROUND_JOBS_ENABLED)

    def test_preview_can_disable_background_jobs(self) -> None:
        async def exercise() -> None:
            app = FastAPI()
            register = AsyncMock()
            timer = AsyncMock()
            game = AsyncMock()
            with (
                patch.object(main, "settings", SimpleNamespace(BACKGROUND_JOBS_ENABLED=False)),
                patch.object(main, "warmup", AsyncMock()),
                patch.object(main, "dispose_engine", AsyncMock()),
                patch.object(main.discord_bot, "register_commands", register),
                patch.object(main.timer_alerts, "watch", timer),
                patch.object(main.game_notify, "watch", game),
            ):
                async with main.lifespan(app):
                    await asyncio.sleep(0)
                register.assert_not_awaited()
                timer.assert_not_awaited()
                game.assert_not_awaited()

        asyncio.run(exercise())

    def test_normal_server_starts_and_stops_background_jobs(self) -> None:
        async def exercise() -> None:
            app = FastAPI()
            started: list[str] = []

            async def watch(name: str) -> None:
                started.append(name)
                await asyncio.Event().wait()

            with (
                patch.object(main, "settings", SimpleNamespace(BACKGROUND_JOBS_ENABLED=True)),
                patch.object(main, "warmup", AsyncMock()),
                patch.object(main, "dispose_engine", AsyncMock()),
                patch.object(main.discord_bot, "register_commands", lambda: watch("discord")),
                patch.object(main.timer_alerts, "watch", lambda: watch("timer")),
                patch.object(main.game_notify, "watch", lambda: watch("game")),
            ):
                async with main.lifespan(app):
                    await asyncio.sleep(0)
                    self.assertCountEqual(started, ["discord", "timer", "game"])
                self.assertTrue(app.state.discord_commands.cancelled())
                self.assertTrue(app.state.timer_alerts.cancelled())
                self.assertTrue(app.state.game_notify.cancelled())

        asyncio.run(exercise())
