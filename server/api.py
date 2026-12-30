from server.platform import runtime

# isort: split

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware

from server.features.retirement import routes as retirement_routes
from server.features.stock_selection import routes as stock_selection_routes
from server.features.strategy import routes as strategy_routes
from server.features.tax import routes as tax_routes
from server.platform import data_dir as data_dir_routes
from server.platform import http as origin_policy
from server.platform import status_routes, user_configs
from server.platform.http import _LocalMutationOriginMiddleware
from server.platform.market_data import routes as market_data_routes
from server.plugins import routes as plugin_routes
from server.plugins.paths import refuse_data_dir_inside_plugin_home

refuse_data_dir_inside_plugin_home(runtime.get_data_dir())

app = FastAPI(title="Meridian API", version="2.0.0")


app.add_middleware(
    CORSMiddleware,
    allow_origins=origin_policy._cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(_LocalMutationOriginMiddleware)
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["localhost", "127.0.0.1", "[::1]", "test", "testserver"],
)
app.middleware("http")(data_dir_routes._require_restart_after_data_directory_change)

app.include_router(status_routes.router)
app.include_router(stock_selection_routes.router)
app.include_router(retirement_routes.router)
app.include_router(market_data_routes.router)
app.include_router(strategy_routes.router)
app.include_router(data_dir_routes.router)
app.include_router(user_configs.router)
app.include_router(tax_routes.router)
app.include_router(plugin_routes.router)
