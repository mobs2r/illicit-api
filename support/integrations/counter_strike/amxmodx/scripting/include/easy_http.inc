#if defined _easy_http_included
  #endinput
#endif
#define _easy_http_included

#pragma reqlib easy_http

// Thin declarations for amxxpc. The running server must load the real
// Next21Team/AmxxEasyHttp module (libcurl). Stock sockets cannot do HTTPS.
// ReAPI is not an HTTP client and is not required by this plugin.

enum EzHttpOptions {
  EzHttpOptions_None = 0
};

enum EzHttpRequest {
  EzHttpRequest_None = 0
};

native EzHttpOptions:ezhttp_create_options();
native ezhttp_option_set_header(EzHttpOptions:options_id, const key[], const value[]);
native ezhttp_option_set_body(EzHttpOptions:options_id, const body[]);
native EzHttpRequest:ezhttp_get(const url[], const on_complete[], EzHttpOptions:options_id = EzHttpOptions:0);
native EzHttpRequest:ezhttp_post(const url[], const on_complete[], EzHttpOptions:options_id = EzHttpOptions:0);
native ezhttp_get_http_code(EzHttpRequest:request_id);
native ezhttp_get_data(EzHttpRequest:request_id, buffer[], max_len);
