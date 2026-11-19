"""New-project defaults. POST passes the app's Host and Origin guards like every mutating route."""
from __future__ import annotations

from fastapi import APIRouter, Depends

from setcut.api.services import Services, get_services
from setcut.defaults import ProjectDefaults, save_defaults

router = APIRouter(prefix="/api/defaults")


@router.post("/from-project/{project_id}")
def defaults_from_project(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """Save the project's Energy and effect settings (not part overrides or ratios) as what new
    projects start from; answers the saved ProjectDefaults. 404 for an unknown project."""
    project = svc.load(project_id)
    d = ProjectDefaults(energy=project.edit_settings.energy, plan=project.edit_settings.plan, effects=project.effect_settings)
    save_defaults(d)
    return d.model_dump(mode="json")
