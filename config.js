// 凯特 · 免服务器版配置
// 聊天通道：公共 MQTT 服务，按顺序尝试，第一个连上就用
window.KATE_CONFIG = {
  server: '',              // 不再需要自建服务器
  brokers: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://test.mosquitto.org:8081/mqtt'
  ]
};
