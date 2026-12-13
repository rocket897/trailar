BEGIN {
  port = (PORT != "" ? PORT : 8090)
  root = (ROOT != "" ? ROOT : "/data/data/com.termux/files/home/ar-trail-go")
  service = "/inet/tcp/" port "/0/0"

  print "bibo.run server listening on http://localhost:" port > "/dev/stderr"
  fflush("/dev/stderr")

  while (1) {
    RS = "\r\n"
    ORS = "\r\n"

    req = ""
    if ((service |& getline req) <= 0) {
      close(service)
      continue
    }

    # Drain remaining HTTP request headers
    while ((service |& getline line) > 0 && line != "") {}

    split(req, parts, " ")
    method = parts[1]
    raw_path = parts[2]
    sub(/\?.*$/, "", raw_path)

    if (raw_path == "/favicon.ico") {
      print "HTTP/1.1 204 No Content" |& service
      print "Connection: close" |& service
      print "" |& service
      close(service)
      continue
    }

    # Block path traversal
    if (index(raw_path, "..") > 0) {
      body = "Forbidden\n"
      print "HTTP/1.1 403 Forbidden" |& service
      print "Content-Type: text/plain; charset=utf-8" |& service
      print "Content-Length: " length(body) |& service
      print "Connection: close" |& service
      print "" |& service
      if (method != "HEAD") printf "%s", body |& service
      close(service)
      continue
    }

    if (raw_path == "/" || raw_path == "") {
      raw_path = "/index.html"
    }

    fpath = root raw_path
    ctype = "application/octet-stream"
    cache = "no-store, no-cache, must-revalidate"

    if (raw_path ~ /\.html$/) {
      ctype = "text/html; charset=utf-8"
    } else if (raw_path ~ /\.js$/ || raw_path ~ /\.mjs$/) {
      ctype = "application/javascript; charset=utf-8"
    } else if (raw_path ~ /\.css$/) {
      ctype = "text/css; charset=utf-8"
    } else if (raw_path ~ /\.json$/) {
      ctype = "application/json; charset=utf-8"
    } else if (raw_path ~ /\.wasm$/) {
      ctype = "application/wasm"
      cache = "public, max-age=3600"
    } else if (raw_path ~ /\.onnx$/) {
      ctype = "application/octet-stream"
      cache = "public, max-age=3600"
    } else if (raw_path ~ /\.svg$/) {
      ctype = "image/svg+xml"
    } else if (raw_path ~ /\.png$/) {
      ctype = "image/png"
    } else if (raw_path ~ /\.jpe?g$/) {
      ctype = "image/jpeg"
    }

    # Read entire file in byte mode (requires gawk -b)
    body = ""
    old_rs = RS
    RS = "^$"
    rc = (getline body < fpath)
    close(fpath)
    RS = old_rs

    if (rc < 0) {
      body = "Not Found\n"
      print "HTTP/1.1 404 Not Found" |& service
      print "Content-Type: text/plain; charset=utf-8" |& service
      print "Cache-Control: no-store" |& service
      print "Content-Length: " length(body) |& service
      print "Connection: close" |& service
      print "" |& service
      if (method != "HEAD") printf "%s", body |& service
      close(service)
      continue
    }

    print "HTTP/1.1 200 OK" |& service
    print "Content-Type: " ctype |& service
    print "Cache-Control: " cache |& service
    print "Access-Control-Allow-Origin: *" |& service
    print "Content-Length: " length(body) |& service
    print "Connection: close" |& service
    print "" |& service
    if (method != "HEAD") printf "%s", body |& service
    close(service)
  }
}
