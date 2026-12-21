"""Google Gemini implementation of LLMProvider using the ``google-genai`` SDK."""

from __future__ import annotations

import json
import logging
import os
import time
import uuid
from typing import Any

from google import genai
from google.genai import types
from google.genai.errors import APIError

from app.config import Settings

from .base import (
    LLMAPIError,
    LLMAuthenticationError,
    LLMProvider,
    LLMRateLimitError,
    LLMResponse,
    LLMTimeoutError,
    Message,
    MetricsSink,
    ToolCall,
    ToolDefinition,
    ToolResult,
)

log = logging.getLogger("app.llm")


class GeminiProvider(LLMProvider):
    def __init__(
        self,
        model: str = "gemini-3.5-flash-lite",
        *,
        api_key: str | None = None,
        max_tokens: int = 16000,
        metrics_sink: MetricsSink | None = None,
    ) -> None:
        self.model = model
        self.max_tokens = max_tokens
        self.metrics_sink = metrics_sink
        key = api_key or os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
        if not key:
            raise LLMAuthenticationError("GEMINI_API_KEY is not set.")
        self.client = genai.Client(api_key=key)

    @classmethod
    def from_settings(cls, settings: Settings, metrics_sink: MetricsSink | None = None) -> GeminiProvider:
        api_key = os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")
        model = os.getenv("GEMINI_MODEL") or "gemini-3.5-flash-lite"
        return cls(
            model=model,
            api_key=api_key,
            max_tokens=settings.anthropic_max_tokens,
            metrics_sink=metrics_sink,
        )

    def _emit(self, meta: dict[str, Any]) -> None:
        if self.metrics_sink is not None:
            self.metrics_sink(meta)

    def _handle_api_error(self, exc: APIError, meta: dict[str, Any], start: float) -> Exception:
        elapsed_ms = int((time.monotonic() - start) * 1000)
        code = getattr(exc, "code", None)
        meta["latency_ms"] = elapsed_ms
        meta["error"] = str(exc)
        self._emit(meta)
        if code in (401, 403):
            return LLMAuthenticationError(f"Gemini authentication/permission error ({code}): {exc}", status_code=code)
        if code == 429:
            return LLMRateLimitError(f"Gemini rate limit reached (429): {exc}")
        if code == 504:
            return LLMTimeoutError(f"Gemini request timed out (504): {exc}")
        retryable = code is not None and code >= 500
        return LLMAPIError(f"Gemini API error ({code}): {exc}", status_code=code, retryable=retryable)

    def generate(self, system_prompt: str, user_prompt: str, *, purpose: str = "generate") -> str:
        meta: dict[str, Any] = {"purpose": purpose, "model": self.model}
        start = time.monotonic()
        try:
            response = self.client.models.generate_content(
                model=self.model,
                contents=user_prompt,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    max_output_tokens=self.max_tokens,
                ),
            )
        except APIError as exc:
            raise self._handle_api_error(exc, meta, start) from exc
        except Exception as exc:
            meta["latency_ms"] = int((time.monotonic() - start) * 1000)
            meta["error"] = str(exc)
            self._emit(meta)
            raise LLMAPIError(f"Gemini call failed: {exc}") from exc

        meta["latency_ms"] = int((time.monotonic() - start) * 1000)
        if response.usage_metadata:
            meta["input_tokens"] = response.usage_metadata.prompt_token_count or 0
            meta["output_tokens"] = response.usage_metadata.candidates_token_count or 0
        self._emit(meta)
        return response.text or ""

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        schema: dict[str, Any],
        *,
        purpose: str = "generate_json",
    ) -> dict[str, Any]:
        meta: dict[str, Any] = {"purpose": purpose, "model": self.model}
        start = time.monotonic()
        try:
            response = self.client.models.generate_content(
                model=self.model,
                contents=user_prompt,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    max_output_tokens=self.max_tokens,
                    response_mime_type="application/json",
                    response_json_schema=schema,
                ),
            )
        except APIError as exc:
            raise self._handle_api_error(exc, meta, start) from exc
        except Exception as exc:
            meta["latency_ms"] = int((time.monotonic() - start) * 1000)
            meta["error"] = str(exc)
            self._emit(meta)
            raise LLMAPIError(f"Gemini JSON call failed: {exc}") from exc

        meta["latency_ms"] = int((time.monotonic() - start) * 1000)
        if response.usage_metadata:
            meta["input_tokens"] = response.usage_metadata.prompt_token_count or 0
            meta["output_tokens"] = response.usage_metadata.candidates_token_count or 0
        self._emit(meta)
        return json.loads(response.text or "{}")

    def chat(
        self,
        system_prompt: str,
        messages: list[Message],
        tools: list[ToolDefinition],
        *,
        purpose: str = "chat",
    ) -> LLMResponse:
        contents: list[types.Content] = []
        for msg in messages:
            role = msg.get("role", "user")
            gemini_role = "model" if role == "assistant" else "user"
            parts: list[types.Part] = []
            content = msg.get("content")
            if isinstance(content, str):
                parts.append(types.Part.from_text(text=content))
            elif isinstance(content, list):
                for item in content:
                    if isinstance(item, dict):
                        if "raw_part" in item:
                            parts.append(types.Part.model_validate(item["raw_part"]))
                            continue
                        itype = item.get("type")
                        if itype == "text":
                            parts.append(types.Part.from_text(text=item.get("text", "")))
                        elif itype == "tool_use":
                            parts.append(
                                types.Part.from_function_call(
                                    name=item["name"],
                                    args=item.get("input", {}),
                                )
                            )
                        elif itype == "tool_result":
                            parts.append(
                                types.Part.from_function_response(
                                    name=item.get("name", "tool"),
                                    response={"result": item.get("content", ""), "is_error": item.get("is_error", False)},
                                )
                            )
            contents.append(types.Content(role=gemini_role, parts=parts))

        gemini_tools = None
        if tools:
            decls = [
                types.FunctionDeclaration(
                    name=t.name,
                    description=t.description,
                    parameters_json_schema=t.input_schema,
                )
                for t in tools
            ]
            gemini_tools = [types.Tool(function_declarations=decls)]

        meta: dict[str, Any] = {"purpose": purpose, "model": self.model}
        start = time.monotonic()
        try:
            response = self.client.models.generate_content(
                model=self.model,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    max_output_tokens=self.max_tokens,
                    tools=gemini_tools,
                ),
            )
        except APIError as exc:
            raise self._handle_api_error(exc, meta, start) from exc
        except Exception as exc:
            meta["latency_ms"] = int((time.monotonic() - start) * 1000)
            meta["error"] = str(exc)
            self._emit(meta)
            raise LLMAPIError(f"Gemini chat call failed: {exc}") from exc

        meta["latency_ms"] = int((time.monotonic() - start) * 1000)
        usage: dict[str, int] = {}
        if response.usage_metadata:
            usage["input_tokens"] = response.usage_metadata.prompt_token_count or 0
            usage["output_tokens"] = response.usage_metadata.candidates_token_count or 0
            meta.update(usage)
        self._emit(meta)

        text_parts: list[str] = []
        tool_calls: list[ToolCall] = []
        assistant_content: list[dict[str, Any]] = []

        if response.candidates and response.candidates[0].content and response.candidates[0].content.parts:
            for part in response.candidates[0].content.parts:
                raw_part = part.model_dump(mode="json", exclude_none=True)
                if part.text:
                    text_parts.append(part.text)
                    assistant_content.append({"type": "text", "text": part.text, "raw_part": raw_part})
                elif part.function_call:
                    fc = part.function_call
                    call_id = f"call_{uuid.uuid4().hex[:12]}"
                    args = dict(fc.args) if fc.args else {}
                    tool_calls.append(ToolCall(id=call_id, name=fc.name, arguments=args))
                    assistant_content.append({"type": "tool_use", "id": call_id, "name": fc.name, "input": args, "raw_part": raw_part})
                else:
                    assistant_content.append({"type": "raw", "raw_part": raw_part})

        stop_reason = "tool_use" if tool_calls else "end_turn"
        return LLMResponse(
            text="".join(text_parts),
            tool_calls=tool_calls,
            stop_reason=stop_reason,
            model=self.model,
            assistant_message={"role": "assistant", "content": assistant_content},
            usage=usage,
        )

    def tool_results_message(self, results: list[ToolResult]) -> Message:
        return {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": r.tool_call_id,
                    "content": r.content,
                    "is_error": r.is_error,
                }
                for r in results
            ],
        }
