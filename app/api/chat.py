from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.agent import stream_genie_events
from app.database import get_db
from app.models import ChatMessage, User
from app.schemas import ChatRequest
from app.security import get_current_user

router = APIRouter(prefix="/api", tags=["chat"])


@router.post("/chat")
async def api_chat_stream(
    payload: ChatRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return StreamingResponse(
        stream_genie_events(
            db=db,
            user=user,
            message=payload.message,
            session_id=payload.session_id,
            language=payload.language,
        ),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/chat/history")
def api_chat_history(
    session_id: str = "default",
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(ChatMessage)
        .filter(ChatMessage.user_id == user.id, ChatMessage.session_id == session_id)
        .order_by(ChatMessage.id.asc())
        .limit(100)
        .all()
    )
    return {
        "ok": True,
        "messages": [
            {
                "role": m.role,
                "content": m.content,
                "tool_trace": m.tool_trace,
                "preview_card": m.preview_card,
                "created_at": m.created_at.isoformat() + "Z",
            }
            for m in rows
        ],
    }
