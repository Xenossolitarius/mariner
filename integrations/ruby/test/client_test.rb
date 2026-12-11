# frozen_string_literal: true

require_relative "test_helper"
require "socket"

# The client's kept connections, against a server of the test's own that counts the connections it accepts
class ClientTest < Minitest::Test
  # A page endpoint answering `{"html":"<p>n</p>"}`, n the call's number; `close` how it ends each answer: `:keep`,
  # `:header` (`Connection: close`) or `:silent` (closed after the answer without saying so, as an idle timeout does)
  class Endpoint
    attr_reader :connections, :calls, :url

    def initialize(close = :keep)
      @close = close
      @connections = 0
      @calls = 0
      @server = TCPServer.new("127.0.0.1", 0)
      @url = "http://127.0.0.1:#{@server.addr[1]}/mfe/_mariner/render"
      @thread = Thread.new { accept }
    end

    def stop
      @thread.kill
      @server.close
    end

    private

    def accept
      loop do
        socket = @server.accept
        @connections += 1
        Thread.new(socket) { |client| serve(client) }
      end
    rescue IOError, SystemCallError
      nil
    end

    def serve(socket)
      while (line = socket.gets)
        next if line.strip.empty?

        length = 0
        while (header = socket.gets) && header != "\r\n"
          length = header.split(":", 2)[1].to_i if header.downcase.start_with?("content-length:")
        end
        socket.read(length)
        @calls += 1
        body = JSON.generate(html: "<p>#{@calls}</p>")
        head = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: #{body.bytesize}\r\n"
        head += "Connection: close\r\n" if @close == :header
        socket.write("#{head}\r\n#{body}")
        break unless @close == :keep
      end
    rescue IOError, SystemCallError
      nil
    ensure
      socket.close
    end
  end

  def setup
    Mariner::Connections.clear
    @endpoints = []
  end

  def teardown
    Mariner::Connections.idle_seconds = nil
    Mariner::Connections.clear
    @endpoints.each(&:stop)
  end

  def endpoint(close = :keep)
    Endpoint.new(close).tap { |made| @endpoints << made }
  end

  def client(url)
    Mariner::PageClient.new(Mariner::Config.new(url: url, timeout: 2.0))
  end

  def test_page_views_share_one_connection
    server = endpoint
    first = client(server.url)
    second = client(server.url)
    assert_equal "<p>1</p>", first.post({}).html
    assert_equal "<p>2</p>", second.post({}).html
    assert_equal "<p>3</p>", first.post({}).html
    assert_equal 1, server.connections
  end

  def test_a_server_closing_each_connection_gets_a_new_one
    server = endpoint(:header)
    page = client(server.url)
    assert_equal ["<p>1</p>", "<p>2</p>", "<p>3</p>"], Array.new(3) { page.post({}).html }
    assert_equal 3, server.connections
  end

  def test_a_kept_connection_the_server_closed_is_tried_again_once
    server = endpoint(:silent)
    page = client(server.url)
    assert_equal "<p>1</p>", page.post({}).html
    sleep 0.05 # the server's close reaches the client's socket
    assert_equal "<p>2</p>", page.post({}).html
    assert_equal 2, server.calls
    assert_equal 2, server.connections
  end

  def test_a_connection_idle_too_long_is_not_used_again
    server = endpoint
    page = client(server.url)
    page.post({})
    Mariner::Connections.idle_seconds = 0
    page.post({})
    assert_equal 2, server.connections
  end
end
