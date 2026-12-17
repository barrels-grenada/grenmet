# wx/middleware.py

from django.conf import settings
from django.http import JsonResponse
from django.shortcuts import redirect
from django.urls import Resolver404, resolve
from rest_framework.views import APIView

from wx.models import WxGroupPageAccess

class AttachWxPermissionsMiddleware:
    """
    Attach a precomputed set of permission strings to request.user_permissions.

    Format:
      "<url_name>:read"
      "<url_name>:write"
      "<url_name>:delete"

    Why:
    - Templates can check permissions without extra DB hits.
    - Vue pages can read them from an endpoint (later) without recomputing.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        # Default for anonymous users
        request.user_permissions = set()

        user = getattr(request, "user", None)
        if not user or not user.is_authenticated:
            return self.get_response(request)

        # Superusers get "all" in the UI
        # (We store a sentinel so template checks can short-circuit.)
        if user.is_superuser:
            request.user_permissions = {"*"}
            return self.get_response(request)

        # Fetch all WxGroupPageAccess rows for all groups the user belongs to
        access_rows = WxGroupPageAccess.objects.filter(
            group__in=user.groups.all()
        ).select_related("page")

        perms = set()

        for row in access_rows:
            url_name = row.page.url_name
            if row.can_read:
                perms.add(f"{url_name}:read")
            if row.can_write:
                perms.add(f"{url_name}:write")
            if row.can_delete:
                perms.add(f"{url_name}:delete")

        request.user_permissions = perms

        return self.get_response(request)

            

class LoginRequiredMiddleware:
    """Refuse anonymous requests to every view that does not enforce its own login.

    Django views written as plain functions (raw_data_list, the summary lists,
    station_report_data and others) check nothing, so anyone who could reach the
    host could read observations. Two layers keep that closed:

    - REST_FRAMEWORK sets DEFAULT_PERMISSION_CLASSES = IsAuthenticated, which
      covers every DRF view, including token/JWT/Basic clients.
    - This middleware covers everything else. DRF views pass through (DRF
      decides, so Authorization-header clients keep working); any other view
      needs a signed-in session, else /api/ paths get 401 and pages redirect to
      the login page.

    PUBLIC_PREFIXES is the allow-list: readiness, the login and password-reset
    pages, DRF's browsable login, Django admin (it has its own login) and static
    files. The token endpoints are DRF views that are public on purpose.
    """

    PUBLIC_PREFIXES = (
        "/health/ready/",
        "/accounts/",
        "/api-auth/",
        "/admin/",
        "/static/",
    )

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        path = request.path_info
        if path.startswith(self.PUBLIC_PREFIXES) or request.user.is_authenticated:
            return self.get_response(request)
        try:
            view_class = getattr(resolve(path).func, "cls", None)
        except Resolver404:
            return self.get_response(request)
        if isinstance(view_class, type) and issubclass(view_class, APIView):
            return self.get_response(request)
        if path.startswith("/api/"):
            return JsonResponse({"detail": "Authentication required."}, status=401)
        return redirect(f"{settings.LOGIN_URL}?next={request.get_full_path()}")
