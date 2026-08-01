#!/usr/bin/env bash
##############################################################################
#  setup-apache.sh  -  QA Agent Platform  -  Apache Reverse-Proxy Site Setup
#  Version: 1.0  |  2026-06-22
#
#  Creates a friendly-URL Apache website that reverse-proxies to the local
#  Node.js service (http://127.0.0.1:<port>). Self-sufficient and idempotent:
#  if Apache / proxy modules are not installed, it INSTALLS THEM FIRST.
#
#  Supports: Ubuntu/Debian (apache2) and RHEL/CentOS/Rocky/AlmaLinux/Fedora (httpd)
#
#  USAGE (run as root):
#    sudo bash setup-apache.sh --host qa-platform.local --port 3000
#
#  Options:
#    --host <name>      Friendly ServerName for the vhost (required)
#    --port <port>      Local Node.js port to proxy to (default 3000)
#    --add-hosts        Add "127.0.0.1 <host>" to /etc/hosts
#    --no-firewall      Do not open port 80 in the firewall
##############################################################################

set -e

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; WHITE='\033[1;37m'; NC='\033[0m'
info()  { echo -e "${CYAN}  $*${NC}"; }
ok()    { echo -e "${GREEN}  [OK]  $*${NC}"; }
warn()  { echo -e "${YELLOW}  [!]   $*${NC}"; }
fail()  { echo -e "${RED}  [ERR] $*${NC}"; exit 1; }
step()  { echo -e "\n${WHITE}[$1] $2${NC}"; }

[[ $EUID -ne 0 ]] && fail "Please run as root: sudo bash $0 --host <name> --port <port>"

# -- Parse args ----------------------------------------------------------------
HOST=""; PORT="3000"; ADD_HOSTS=false; DO_FIREWALL=true
while [[ $# -gt 0 ]]; do
    case "$1" in
        --host)  HOST="$2"; shift 2 ;;
        --port)  PORT="$2"; shift 2 ;;
        --add-hosts)   ADD_HOSTS=true; shift ;;
        --no-firewall) DO_FIREWALL=false; shift ;;
        *) fail "Unknown option: $1" ;;
    esac
done
[[ -z "$HOST" ]] && fail "--host is required (e.g. --host qa-platform.local)"

echo -e "\n${CYAN}==============================================================${NC}"
echo -e "${CYAN}  QA Agent Platform - Apache Reverse Proxy Setup${NC}"
echo -e "${CYAN}==============================================================${NC}\n"
info "Host    : $HOST"
info "Proxy to: http://127.0.0.1:$PORT"

# -- Detect OS family ----------------------------------------------------------
[[ -f /etc/os-release ]] || fail "Cannot detect OS (/etc/os-release missing)."
source /etc/os-release
OS_ID="${ID,,}"
case "$OS_ID" in
    ubuntu|debian) FAMILY="deb"; APACHE_SVC="apache2" ;;
    rhel|centos|rocky|almalinux|fedora) FAMILY="rpm"; APACHE_SVC="httpd" ;;
    *) fail "Unsupported OS: $OS_ID" ;;
esac
info "Detected: $PRETTY_NAME (apache service: $APACHE_SVC)"

##############################################################################
# [1] Install Apache + proxy modules FIRST if missing
##############################################################################
step 1 "Ensuring Apache + proxy modules are installed..."
if [[ "$FAMILY" == "deb" ]]; then
    if ! command -v apache2 &>/dev/null; then
        info "Installing apache2..."
        apt-get update -y -qq
        apt-get install -y -qq apache2
    fi
    # Enable required modules (idempotent)
    a2enmod proxy proxy_http headers rewrite >/dev/null 2>&1 || true
    ok "apache2 + modules (proxy, proxy_http, headers, rewrite) ready."
else
    if ! command -v httpd &>/dev/null; then
        info "Installing httpd..."
        dnf install -y -q httpd 2>/dev/null || yum install -y -q httpd
    fi
    # On RHEL, proxy modules ship with httpd and load via /etc/httpd/conf.modules.d/*.
    ok "httpd ready (proxy modules load by default)."
fi

##############################################################################
# [2] Write the reverse-proxy vhost
##############################################################################
step 2 "Writing reverse-proxy virtual host..."

VHOST_CONTENT="# QA Agent Platform - Apache reverse proxy (generated $(date '+%Y-%m-%d %H:%M:%S'))
<VirtualHost *:80>
    ServerName ${HOST}

    ProxyPreserveHost On
    ProxyRequests Off

    # Forward real client info to the Node backend for accurate audit logging
    RequestHeader set X-Forwarded-Proto \"http\"
    RequestHeader set X-Forwarded-Host \"%{HTTP_HOST}e\"

    ProxyPass        / http://127.0.0.1:${PORT}/
    ProxyPassReverse / http://127.0.0.1:${PORT}/

    # WebSocket upgrade (server uses ws:// for live run streaming)
    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteRule /(.*) ws://127.0.0.1:${PORT}/\$1 [P,L]

    ErrorLog  \${APACHE_LOG_DIR:-/var/log/httpd}/qa-agent-platform-error.log
    CustomLog \${APACHE_LOG_DIR:-/var/log/httpd}/qa-agent-platform-access.log combined
</VirtualHost>"

if [[ "$FAMILY" == "deb" ]]; then
    VHOST_FILE="/etc/apache2/sites-available/qa-agent-platform.conf"
    echo "$VHOST_CONTENT" > "$VHOST_FILE"
    a2ensite qa-agent-platform.conf >/dev/null 2>&1 || true
    # proxy_wstunnel for websocket
    a2enmod proxy_wstunnel >/dev/null 2>&1 || true
    ok "vhost written: $VHOST_FILE"
else
    VHOST_FILE="/etc/httpd/conf.d/qa-agent-platform.conf"
    echo "$VHOST_CONTENT" > "$VHOST_FILE"
    ok "vhost written: $VHOST_FILE"
fi

##############################################################################
# [3] SELinux (RHEL) — allow httpd to make network connections
##############################################################################
if [[ "$FAMILY" == "rpm" ]] && command -v getenforce &>/dev/null && [[ "$(getenforce)" != "Disabled" ]]; then
    step 3 "Configuring SELinux for httpd proxy..."
    setsebool -P httpd_can_network_connect 1 || warn "Could not set httpd_can_network_connect (set manually if proxy 503s)."
    ok "SELinux: httpd_can_network_connect enabled."
fi

##############################################################################
# [4] Validate config + (re)start Apache
##############################################################################
step 4 "Validating + starting Apache..."
if [[ "$FAMILY" == "deb" ]]; then
    apache2ctl configtest || fail "Apache config test failed - see output above."
    systemctl enable apache2 >/dev/null 2>&1 || true
    systemctl restart apache2
else
    httpd -t || fail "httpd config test failed - see output above."
    systemctl enable httpd >/dev/null 2>&1 || true
    systemctl restart httpd
fi
ok "Apache running and enabled on boot."

##############################################################################
# [5] Firewall (open port 80)
##############################################################################
if $DO_FIREWALL; then
    step 5 "Opening firewall for HTTP (port 80)..."
    if command -v ufw &>/dev/null && ufw status | grep -q "active"; then
        ufw allow 80/tcp >/dev/null 2>&1 || true; ok "ufw: port 80 allowed."
    elif command -v firewall-cmd &>/dev/null && systemctl is-active --quiet firewalld; then
        firewall-cmd --permanent --add-service=http >/dev/null 2>&1 || true
        firewall-cmd --reload >/dev/null 2>&1 || true; ok "firewalld: http allowed."
    else
        warn "No active ufw/firewalld detected - open port 80 manually if needed."
    fi
fi

##############################################################################
# [6] Optional /etc/hosts entry
##############################################################################
if $ADD_HOSTS; then
    step 6 "Adding /etc/hosts entry..."
    if grep -q "$HOST" /etc/hosts; then
        ok "/etc/hosts already has $HOST."
    else
        echo "127.0.0.1   $HOST" >> /etc/hosts
        ok "Added: 127.0.0.1 $HOST"
    fi
fi

echo -e "\n${GREEN}==============================================================${NC}"
echo -e "${GREEN}  Apache reverse proxy ready${NC}"
echo -e "${GREEN}==============================================================${NC}"
echo -e "${GREEN}  Friendly URL : http://${HOST}${NC}"
echo -e "${GREEN}  Proxies to   : http://127.0.0.1:${PORT}${NC}"
echo -e "${WHITE}  Point '${HOST}' at this server via DNS or clients' /etc/hosts.${NC}\n"
