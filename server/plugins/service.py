from server.platform import runtime
from server.plugins.host import PluginHost

host = PluginHost(data_dir=runtime.get_data_dir)
