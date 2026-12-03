# Runs the numbered scripts in this folder (NNN-*.rb), in order, with Rails
# loaded. The zammad-migrate service (migration/compose.yml) runs this on every
# `docker compose up`, so every script must be idempotent.
#
# MIGRATIONS="002 004" runs only those numbers (see run.sh).
#
# A failing script doesn't stop the others; the run exits non-zero at the end,
# so `docker compose ps -a` shows zammad-migrate as failed.

only    = ENV['MIGRATIONS'].to_s.split
scripts = Dir[File.join(__dir__, '[0-9][0-9][0-9]-*.rb')].sort
scripts.select! { |f| only.include?(File.basename(f)[0, 3]) } if only.any?

failed = []
scripts.each do |file|
  name = File.basename(file)
  puts "==> #{name}"
  begin
    load file, true # own namespace per script: constants don't clash
  rescue SystemExit, StandardError => e
    # abort('...') raises SystemExit carrying its message.
    msg = e.is_a?(SystemExit) ? e.message : "#{e.class}: #{e.message}"
    warn "!! #{name} failed: #{msg}"
    failed << name
  end
end

if failed.any?
  warn "!! failed: #{failed.join(', ')}"
  exit 1
end
puts "migrations done (#{scripts.size})"
