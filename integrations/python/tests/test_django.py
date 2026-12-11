"""Django: the Jinja2 backend with `mariner_fe.django.environment`, its WSGI application wrapped."""

import django
import pytest
from conftest import SECRET, echo_of
from django.conf import settings
from werkzeug.test import Client

from mariner_fe import FORM_JSON, FORM_PIPE, MarinerConfig, MarinerWSGIMiddleware

TEMPLATE = (
    "<!doctype html><html><head><title>t</title></head><body>"
    "{{ mariner_island('cart', {'who': who}, fallback='<p>…</p>') }}{{ mariner_cargo('cart', {'who': who}) }}"
    "</body></html>"
)


def view(request):
    from django.http import HttpResponse
    from django.template import engines

    return HttpResponse(engines["jinja2"].from_string(TEMPLATE).render({"who": "Đuro <&> 'x'"}, request))


def streamed(request):
    from django.http import StreamingHttpResponse

    return StreamingHttpResponse(iter([b'<mariner-island ssr name="cart"></mariner-island>']), content_type="text/html")


urlpatterns = []


@pytest.fixture(scope="module")
def application():
    from django.urls import path

    if not settings.configured:
        settings.configure(
            DEBUG=False,
            ALLOWED_HOSTS=["*"],
            ROOT_URLCONF=__name__,
            SECRET_KEY="test",
            MIDDLEWARE=[],
            TEMPLATES=[
                {
                    "BACKEND": "django.template.backends.jinja2.Jinja2",
                    "OPTIONS": {"environment": "mariner_fe.django.environment"},
                }
            ],
        )
        django.setup()
    urlpatterns[:] = [path("page", view), path("stream", streamed)]
    from django.core.wsgi import get_wsgi_application

    return get_wsgi_application()


@pytest.mark.parametrize("form", [FORM_PIPE, FORM_JSON])
def test_a_django_page_is_rendered(application, render_url, form):
    client = Client(MarinerWSGIMiddleware(application, MarinerConfig(url=render_url, secret=SECRET, form=form)))
    response = client.get("/page")
    echo = echo_of(response.get_data(as_text=True))
    assert echo["islands"] == [{"app": "cart", "props": {"who": "Đuro <&> 'x'"}}]
    assert echo["cargo"] == {"cart": {"who": "Đuro <&> 'x'"}}
    assert int(response.headers["Content-Length"]) == len(response.get_data())


def test_a_streaming_response_passes(application, render_url):
    client = Client(MarinerWSGIMiddleware(application, MarinerConfig(url=render_url, secret=SECRET)))
    assert client.get("/stream").get_data() == b'<mariner-island ssr name="cart"></mariner-island>'
