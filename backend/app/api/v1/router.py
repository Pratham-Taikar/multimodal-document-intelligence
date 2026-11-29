from fastapi import APIRouter
from app.api.v1.endpoints import (
    assets,
    auth,
    documents,
    health,
    mcq,
    rag,
    research,
    short_answer,
    study_activity,
    subjects,
)

api_router = APIRouter()

# Include version 1 endpoint routers
api_router.include_router(health.router, tags=["Health"])
api_router.include_router(auth.router)
api_router.include_router(subjects.router)
api_router.include_router(documents.router)
api_router.include_router(research.router)
api_router.include_router(rag.router)
api_router.include_router(assets.router)
api_router.include_router(mcq.router)
api_router.include_router(short_answer.router)
api_router.include_router(study_activity.router)
