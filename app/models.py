import datetime as dt
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship

from app.database import Base


def utcnow() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    email = Column(String(255), unique=True, index=True, nullable=False)
    name = Column(String(120), nullable=False)
    password_hash = Column(String(255), nullable=False)
    is_eval_user = Column(Boolean, default=False, nullable=False)

    # Profile & dietary safety settings
    city = Column(String(80), nullable=False, default="Bengaluru")
    address = Column(String(255), nullable=False, default="MG Road, Bengaluru")
    lat = Column(Float, nullable=False, default=12.9716)
    lng = Column(Float, nullable=False, default=77.5946)
    diet = Column(String(32), nullable=False, default="veg")  # veg | jain | eggetarian | nonveg
    allergens = Column(JSON, nullable=False, default=list)  # list[str]
    budget = Column(Integer, nullable=False, default=500)

    created_at = Column(DateTime, default=utcnow, nullable=False)

    tokens = relationship("AuthToken", back_populates="user", cascade="all, delete-orphan")
    cart_items = relationship("CartItem", back_populates="user", cascade="all, delete-orphan")
    orders = relationship("Order", back_populates="user", cascade="all, delete-orphan")


class AuthToken(Base):
    __tablename__ = "auth_tokens"

    id = Column(Integer, primary_key=True, index=True)
    token = Column(String(128), unique=True, index=True, nullable=False)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    label = Column(String(80), default="session", nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    expires_at = Column(DateTime, nullable=True)

    user = relationship("User", back_populates="tokens")


class Restaurant(Base):
    __tablename__ = "restaurants"

    id = Column(String(16), primary_key=True)  # R001..R120
    name = Column(String(160), nullable=False, index=True)
    city = Column(String(80), nullable=False, index=True)
    cuisine = Column(String(80), nullable=False, index=True)
    description = Column(Text, nullable=False, default="")
    lat = Column(Float, nullable=False)
    lng = Column(Float, nullable=False)
    rating = Column(Float, nullable=False, index=True)
    open_hours = Column(String(40), nullable=False)
    is_open = Column(Boolean, nullable=False, default=True, index=True)
    price_band = Column(Integer, nullable=False, default=2, index=True)

    dishes = relationship("Dish", back_populates="restaurant", cascade="all, delete-orphan")


class Dish(Base):
    __tablename__ = "dishes"

    id = Column(String(16), primary_key=True)  # D0001..D3000
    restaurant_id = Column(String(16), ForeignKey("restaurants.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(180), nullable=False, index=True)
    veg_type = Column(String(16), nullable=False, index=True)  # veg | egg | nonveg
    jain_friendly = Column(Boolean, nullable=False, default=False, index=True)
    spice_level = Column(Integer, nullable=False, default=2)  # 0..5 in dataset
    allergens = Column(JSON, nullable=False, default=list)  # list[str]
    price = Column(Integer, nullable=False, index=True)  # INR
    prep_minutes = Column(Integer, nullable=False, default=15)
    rating = Column(Float, nullable=False, default=4.0)

    restaurant = relationship("Restaurant", back_populates="dishes")


class CartItem(Base):
    __tablename__ = "cart_items"
    __table_args__ = (UniqueConstraint("user_id", "dish_id", name="uq_cart_user_dish"),)

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    restaurant_id = Column(String(16), ForeignKey("restaurants.id", ondelete="CASCADE"), nullable=False)
    dish_id = Column(String(16), ForeignKey("dishes.id", ondelete="CASCADE"), nullable=False)
    quantity = Column(Integer, nullable=False, default=1)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    user = relationship("User", back_populates="cart_items")
    dish = relationship("Dish")
    restaurant = relationship("Restaurant")


class OrderConfirmation(Base):
    """Single-use, time-bounded, cart-hash-bound confirmation token from preview_order."""
    __tablename__ = "order_confirmations"

    confirmation_id = Column(String(64), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    cart_hash = Column(String(64), nullable=False)
    items_snapshot = Column(JSON, nullable=False)
    restaurant_ids = Column(JSON, nullable=False)
    total_amount = Column(Integer, nullable=False)
    delivery_address = Column(String(255), nullable=False)
    estimated_eta_minutes = Column(Integer, nullable=False)
    requires_high_value_confirm = Column(Boolean, nullable=False, default=False)
    high_value_confirmed = Column(Boolean, nullable=False, default=False)
    used = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    expires_at = Column(DateTime, nullable=False)


class Order(Base):
    __tablename__ = "orders"

    id = Column(String(32), primary_key=True)  # e.g. ORD-XXXXXXXX
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    restaurant_id = Column(String(16), ForeignKey("restaurants.id"), nullable=False)
    restaurant_name = Column(String(160), nullable=False)
    status = Column(String(32), nullable=False, default="PLACED", index=True)
    # PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED | CANCELLED
    items = Column(JSON, nullable=False)
    subtotal = Column(Integer, nullable=False)
    delivery_fee = Column(Integer, nullable=False, default=0)
    taxes = Column(Integer, nullable=False, default=0)
    total_amount = Column(Integer, nullable=False)
    delivery_address = Column(String(255), nullable=False)
    eta_minutes = Column(Integer, nullable=False)
    confirmation_id = Column(String(64), nullable=False)
    payment_method = Column(String(32), nullable=False, default="UPI")
    notes = Column(String(255), nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)
    cancelled_at = Column(DateTime, nullable=True)

    user = relationship("User", back_populates="orders")
    events = relationship("OrderEvent", back_populates="order", cascade="all, delete-orphan", order_by="OrderEvent.timestamp")


class OrderEvent(Base):
    __tablename__ = "order_events"

    id = Column(Integer, primary_key=True, index=True)
    order_id = Column(String(32), ForeignKey("orders.id", ondelete="CASCADE"), nullable=False, index=True)
    status = Column(String(32), nullable=False)
    message = Column(String(255), nullable=False)
    timestamp = Column(DateTime, default=utcnow, nullable=False)

    order = relationship("Order", back_populates="events")


class ChatMessage(Base):
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    session_id = Column(String(64), nullable=False, index=True, default="default")
    role = Column(String(16), nullable=False)  # user | assistant
    content = Column(Text, nullable=False)
    tool_trace = Column(JSON, nullable=True)
    preview_card = Column(JSON, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)


class GroupOrder(Base):
    """Bonus: shareable group cart where friends add items via a link."""
    __tablename__ = "group_orders"

    code = Column(String(16), primary_key=True)
    host_user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    title = Column(String(120), nullable=False, default="Group Feast")
    city = Column(String(80), nullable=False, default="Bengaluru")
    status = Column(String(24), nullable=False, default="OPEN")  # OPEN | LOCKED | ORDERED
    created_at = Column(DateTime, default=utcnow, nullable=False)

    items = relationship("GroupOrderItem", back_populates="group", cascade="all, delete-orphan")


class GroupOrderItem(Base):
    __tablename__ = "group_order_items"

    id = Column(Integer, primary_key=True, index=True)
    group_code = Column(String(16), ForeignKey("group_orders.code", ondelete="CASCADE"), nullable=False, index=True)
    participant_name = Column(String(80), nullable=False)
    dish_id = Column(String(16), ForeignKey("dishes.id", ondelete="CASCADE"), nullable=False)
    restaurant_id = Column(String(16), ForeignKey("restaurants.id", ondelete="CASCADE"), nullable=False)
    quantity = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    group = relationship("GroupOrder", back_populates="items")
    dish = relationship("Dish")
    restaurant = relationship("Restaurant")


class SessionSafetyOverride(Base):
    """Per-(user, session) stricter diet & allergen constraints stated during chat."""
    __tablename__ = "session_safety_overrides"
    __table_args__ = (UniqueConstraint("user_id", "session_id", name="uq_session_safety"),)

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    session_id = Column(String(64), nullable=False, index=True)
    strict_diet = Column(String(32), nullable=True)  # Only ever tightens profile diet
    extra_allergens = Column(JSON, nullable=False, default=list)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)
