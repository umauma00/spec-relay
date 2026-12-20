def run(x)
  send_mail "secret" if x
  unless x
    File.write "out", "secret"
  end
  x ? 1 : 0
end
