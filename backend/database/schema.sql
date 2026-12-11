CREATE DATABASE IF NOT EXISTS flashshield_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE flashshield_db;

CREATE TABLE IF NOT EXISTS products (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  category VARCHAR(100) NOT NULL,
  original_price DECIMAL(12, 2) NOT NULL,
  flash_price DECIMAL(12, 2) NOT NULL,
  discount_percent INT NOT NULL,
  stock_available INT NOT NULL,
  badge VARCHAR(100) NOT NULL,
  image_url VARCHAR(512) NOT NULL,
  description TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
  setting_value JSON NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS request_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id VARCHAR(32) NULL UNIQUE,
  idempotency_key VARCHAR(128) NULL,
  idempotency_fingerprint CHAR(64) NULL,
  response_json JSON NULL,
  client_id VARCHAR(128) NOT NULL,
  product_id VARCHAR(64) NOT NULL,
  product_name VARCHAR(255) NOT NULL,
  algorithm VARCHAR(32) NOT NULL,
  request_timestamp DATETIME(3) NOT NULL,
  timestamp_ms BIGINT UNSIGNED NOT NULL,
  decision ENUM('ALLOW', 'BLOCK') NOT NULL,
  http_status SMALLINT UNSIGNED NOT NULL,
  response_time_ms DECIMAL(12, 4) NOT NULL,
  source VARCHAR(32) NOT NULL,
  remaining INT UNSIGNED NOT NULL,
  retry_after_ms BIGINT UNSIGNED NOT NULL,
  details JSON NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE INDEX uq_request_logs_idempotency_key (idempotency_key),
  INDEX idx_request_logs_client (client_id),
  INDEX idx_request_logs_decision (decision),
  INDEX idx_request_logs_algorithm (algorithm),
  INDEX idx_request_logs_algorithm_id (algorithm, id),
  INDEX idx_request_logs_decision_id (decision, id),
  INDEX idx_request_logs_client_id_id (client_id, id),
  CONSTRAINT fk_request_logs_product FOREIGN KEY (product_id) REFERENCES products (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS purchase_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_log_id BIGINT UNSIGNED NOT NULL UNIQUE,
  client_id VARCHAR(128) NOT NULL,
  product_id VARCHAR(64) NOT NULL,
  algorithm VARCHAR(32) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_purchase_requests_product (product_id),
  CONSTRAINT fk_purchase_requests_log FOREIGN KEY (request_log_id)
    REFERENCES request_logs (id),
  CONSTRAINT fk_purchase_requests_product FOREIGN KEY (product_id)
    REFERENCES products (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS rate_limit_states (
  algorithm VARCHAR(32) NOT NULL,
  client_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  state_json JSON NULL,
  expires_at_ms BIGINT UNSIGNED NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (algorithm, client_id),
  INDEX idx_rate_limit_states_expiry (algorithm, updated_at),
  INDEX idx_rate_limit_states_expires_at (algorithm, expires_at_ms)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS test_rate_limit_states (
  algorithm VARCHAR(32) NOT NULL,
  client_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  config_json JSON NULL,
  state_json JSON NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (algorithm, client_id)
) ENGINE=InnoDB;
