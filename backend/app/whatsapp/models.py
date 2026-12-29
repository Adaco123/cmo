"""Solicitudes de cita recibidas por WhatsApp (el consultorio las confirma)."""
from app.db import db, BaseModelMixin


class SolicitudCita(db.Model, BaseModelMixin):
    __tablename__ = "solicitudes_cita_whatsapp"

    ESTADO_PENDIENTE = "pendiente"
    ESTADO_ATENDIDA = "atendida"
    ESTADO_DESCARTADA = "descartada"
    ESTADOS_VALIDOS = (ESTADO_PENDIENTE, ESTADO_ATENDIDA, ESTADO_DESCARTADA)

    id = db.Column(db.BigInteger, primary_key=True, autoincrement=True)

    telefono = db.Column(db.String(30), nullable=False, index=True)
    # Solo si el número coincide con UN paciente registrado; si no, queda NULL.
    paciente_id = db.Column(db.BigInteger, db.ForeignKey("pacientes.id", ondelete="SET NULL"), nullable=True)

    nombre_paciente = db.Column(db.String(150))
    medico_o_especialidad = db.Column(db.String(150))
    fecha_hora_preferida = db.Column(db.String(150))
    motivo = db.Column(db.String(300))

    estado = db.Column(db.String(20), nullable=False, default=ESTADO_PENDIENTE)

    created_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)
    updated_at = db.Column(
        db.DateTime(timezone=True),
        server_default=db.func.now(),
        onupdate=db.func.now(),
        nullable=False,
    )

    __table_args__ = (
        db.CheckConstraint(
            "estado IN ('pendiente', 'atendida', 'descartada')",
            name="ck_solicitudes_cita_whatsapp_estado",
        ),
    )

    paciente = db.relationship("Paciente")

    def a_dict(self):
        return {
            "id": self.id,
            "telefono": self.telefono,
            "paciente_id": self.paciente_id,
            "paciente": (
                f"{self.paciente.nombres} {self.paciente.apellidos}" if self.paciente else None
            ),
            "nombre_paciente": self.nombre_paciente,
            "medico_o_especialidad": self.medico_o_especialidad,
            "fecha_hora_preferida": self.fecha_hora_preferida,
            "motivo": self.motivo,
            "estado": self.estado,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class RecordatorioCita(db.Model, BaseModelMixin):
    """Un registro por cita: evita enviar dos veces el recordatorio de 24 horas."""
    __tablename__ = "recordatorios_cita_whatsapp"

    ESTADO_ENVIADO = "enviado"
    ESTADO_ERROR = "error"
    MAX_INTENTOS = 3

    id = db.Column(db.BigInteger, primary_key=True, autoincrement=True)
    cita_id = db.Column(
        db.BigInteger, db.ForeignKey("citas.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    estado = db.Column(db.String(20), nullable=False, default=ESTADO_ERROR)
    intentos = db.Column(db.SmallInteger, nullable=False, default=0)
    ultimo_error = db.Column(db.String(500))
    enviado_at = db.Column(db.DateTime(timezone=True))
    created_at = db.Column(db.DateTime(timezone=True), server_default=db.func.now(), nullable=False)
