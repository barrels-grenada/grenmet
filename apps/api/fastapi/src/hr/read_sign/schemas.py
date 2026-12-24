import uuid
from datetime import date

from pydantic import Field

from src.models import BaseModel, UtcDateTime


class ReadSignPublish(BaseModel):
    """What HR says about a version besides the file itself."""

    due_on: date
    everyone: bool = False
    department_ids: list[str] = Field(default_factory=list, max_length=100)
    change_note: str | None = Field(default=None, max_length=1000)


class ReadSignDepartment(BaseModel):
    id: str
    name: str


class ReadSignDocumentPublic(BaseModel):
    """One document with its newest version. Counts cover the departments where the
    caller may see who confirmed; they are empty when it reaches none of those."""

    id: uuid.UUID
    organisation_id: str
    title: str
    version_id: uuid.UUID
    version_number: int
    change_note: str | None = None
    due_on: date
    everyone: bool
    departments: list[ReadSignDepartment]
    published_at: UtcDateTime
    withdrawn_at: UtcDateTime | None = None
    needed: int | None = None
    confirmed: int | None = None
    can_publish: bool = False
    can_withdraw: bool = False
    can_remind: bool = False


class ReadSignDocumentList(BaseModel):
    data: list[ReadSignDocumentPublic]
    count: int
    page: int
    size: int
    can_publish: bool
    can_publish_to_everyone: bool
    departments: list[ReadSignDepartment] = Field(
        description="Departments the caller may put a document out to."
    )


class ReadSignReaderPublic(BaseModel):
    user_id: uuid.UUID
    name: str
    department_name: str
    opened_at: UtcDateTime | None = None
    confirmed_at: UtcDateTime | None = None
    signer_name: str | None = None


class ReadSignReaderList(BaseModel):
    document: ReadSignDocumentPublic
    data: list[ReadSignReaderPublic]
    count: int
    page: int
    size: int


class ReadSignVersionPublic(BaseModel):
    number: int
    published_at: UtcDateTime
    file_sha256: str = Field(description="SHA-256 of the file as it was put out.")
    confirmed: int


class ReadSignConfirmationPublic(BaseModel):
    """One confirmation as it was given: it stays when the person moves or leaves."""

    id: uuid.UUID
    user_id: uuid.UUID = Field(description="The account that confirmed.")
    signer_name: str
    account_name: str | None = Field(
        default=None,
        description="The name on that account now; empty when it has none to show.",
    )
    department_name: str = Field(description="Where the person worked at that time.")
    confirmed_at: UtcDateTime


class ReadSignConfirmationList(BaseModel):
    document_id: uuid.UUID
    organisation_id: str
    title: str
    versions: list[ReadSignVersionPublic]
    version_number: int
    data: list[ReadSignConfirmationPublic]
    count: int
    page: int
    size: int


class ReadSignRemindersPublic(BaseModel):
    waiting: int
    reminded: int = Field(
        description="People told now. Nobody is told twice in 20 hours about one version."
    )


class MyReadSignPublic(BaseModel):
    version_id: uuid.UUID
    title: str
    version_number: int
    change_note: str | None = None
    due_on: date
    opened_at: UtcDateTime | None = None
    confirmed_at: UtcDateTime | None = None
    signer_name: str | None = None


class MyReadSignList(BaseModel):
    data: list[MyReadSignPublic]
    count: int
    page: int
    size: int
    waiting: int
