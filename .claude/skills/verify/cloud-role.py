"""Give a seeded person a role in the GAA organisation, on the walk database.

Run through `cloud-stack.sh role <email> <role>`, which sets the local settings.
"""

import sys

sys.path.insert(0, "scripts")

import seed_e2e_hr as hr
from sqlalchemy import select
from sqlalchemy.orm import Session

email, role = sys.argv[1:3]
with Session(hr.engine) as session:
    user = session.scalars(select(hr.User).where(hr.User.email == email)).one()
    hr._assign(session, user, role, hr.RoleAssignmentScope.ALL)
    session.commit()
print(f"{email} now holds {role}")
