"""Vertical configuration loader.

A vertical is a YAML file in `verticals/` that defines everything domain specific:
entity schemas, agent instructions, memory categories, events, workflows, tools,
escalation policies, approval requirements, dashboard metrics, brand and demo fixtures.
The core engine never imports vertical-specific code.
"""

from functools import lru_cache
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .config import get_settings

BUILTIN_WORKFLOWS = {"human_review"}

STEP_TYPES = {
    "tool",
    "customer_message",
    "approval",
    "human_escalation",
    "wait_external",
    "memory_update",
    "schedule_event",
    "complete",
}


class Loose(BaseModel):
    model_config = ConfigDict(extra="allow")


class FieldDef(Loose):
    key: str
    label: str
    type: str = "string"


class EntitySchema(Loose):
    label: str
    title_field: str = "name"
    fields: list[FieldDef]


class MemoryCategory(Loose):
    key: str
    label: str


class EventDef(Loose):
    type: str
    label: str
    description: str = ""
    workflow: str | None = None
    proactive: bool = True


class ToolDef(Loose):
    name: str
    description: str
    handler: str
    system: str = "Simulated system"
    scope: str = "customer:read"
    policy: Literal["auto", "requires_approval"] = "auto"
    input_schema: dict[str, Any] = Field(default_factory=dict)
    output_schema: dict[str, Any] = Field(default_factory=dict)
    retry: dict[str, Any] = Field(default_factory=lambda: {"max_attempts": 3})
    mode: Literal["mock", "live"] = "mock"
    data: dict[str, Any] = Field(default_factory=dict)


class StepDef(Loose):
    key: str
    name: str
    type: str
    when: dict[str, Any] | None = None

    @model_validator(mode="after")
    def _check_type(self) -> "StepDef":
        if self.type not in STEP_TYPES:
            raise ValueError(f"unknown step type {self.type!r}")
        return self


class WorkflowDef(Loose):
    name: str
    objective: str
    minutes_saved: float = 15
    outcome_label: str = "Case completed"
    steps: list[StepDef]


class EscalationRule(Loose):
    policy: str
    label: str
    keywords: list[str] = Field(default_factory=list)
    action: Literal["require_human", "require_specialist", "agent_allowed"] = "require_human"
    assigned_role: str = "Staff"
    customer_reply: str = ""


class Intent(Loose):
    key: str
    keywords: list[str] = Field(default_factory=list)
    reply: str = ""
    start_workflow: str | None = None
    memory_query: bool = False


class Scenario(Loose):
    id: str
    name: str
    customer_id: str
    event_type: str
    summary: str
    talk_track: list[str] = Field(default_factory=list)


class Vertical(Loose):
    id: str
    name: str
    description: str = ""
    primary_entity: str
    agent: dict[str, Any]
    entity_schemas: dict[str, EntitySchema]
    memory_categories: list[MemoryCategory]
    events: list[EventDef]
    tools: list[ToolDef]
    workflows: dict[str, WorkflowDef]
    escalation: list[EscalationRule] = Field(default_factory=list)
    intents: list[Intent] = Field(default_factory=list)
    default_suggestions: list[str] = Field(default_factory=list)
    metrics: dict[str, Any] = Field(default_factory=dict)
    scenarios: list[Scenario] = Field(default_factory=list)
    fixtures: dict[str, Any]

    @model_validator(mode="after")
    def _cross_check(self) -> "Vertical":
        tool_names = {t.name for t in self.tools}
        for wf_key, wf in self.workflows.items():
            for step in wf.steps:
                tool = getattr(step, "tool", None)
                if step.type == "tool" and tool not in tool_names:
                    raise ValueError(f"workflow {wf_key} step {step.key} references unknown tool {tool!r}")
        for ev in self.events:
            if ev.workflow and ev.workflow not in self.workflows and ev.workflow not in BUILTIN_WORKFLOWS:
                raise ValueError(f"event {ev.type} references unknown workflow {ev.workflow!r}")
        return self

    def tool(self, name: str) -> ToolDef:
        for t in self.tools:
            if t.name == name:
                return t
        raise KeyError(name)

    def event(self, event_type: str) -> EventDef:
        for e in self.events:
            if e.type == event_type:
                return e
        raise KeyError(event_type)


@lru_cache
def load_verticals() -> dict[str, Vertical]:
    directory = get_settings().verticals_dir
    verticals: dict[str, Vertical] = {}
    for path in sorted(directory.glob("*.yaml")):
        raw = yaml.safe_load(path.read_text())
        vertical = Vertical.model_validate(raw)
        verticals[vertical.id] = vertical
    if not verticals:
        raise RuntimeError(f"no vertical configurations found in {directory}")
    return verticals


def get_vertical(vertical_id: str) -> Vertical:
    return load_verticals()[vertical_id]
