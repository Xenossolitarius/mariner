package mariner.spring;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.List;
import java.util.function.Consumer;

/**
 * A page as it goes to the visitor ({@link MarinerPages#pipe}): the response headers to change, then its body as the
 * page endpoint's answer arrives ({@link #writeTo}, once). A page that went to no call (no island, a failure), or
 * through the JSON form, is one part, its length known. With {@link MarinerConfig#islandRedirects} it may be a
 * redirect in place of the page ({@link #redirect}). Close it when it is not written (the call's connection).
 */
public final class PipedPage implements AutoCloseable {

  /** The most read from the answer at once: what has come, up to this */
  static final int PART_SIZE = 32 * 1024;

  private final byte[] first;
  private final int firstLength;
  private final InputStream rest;
  private final Recoder recoder;
  private final String cacheControl;
  private final String vary;
  private final List<String> cookies;
  private final String accelBuffering;
  private final long contentLength;
  private final boolean streamed;
  private final boolean changed;
  private final Consumer<String> warn;
  private final String redirect;

  PipedPage(
      byte[] first,
      int firstLength,
      InputStream rest,
      Recoder recoder,
      String cacheControl,
      String vary,
      List<String> cookies,
      String accelBuffering,
      long contentLength,
      boolean streamed,
      boolean changed,
      Consumer<String> warn,
      String redirect) {
    this.first = first;
    this.firstLength = firstLength;
    this.rest = rest;
    this.recoder = recoder;
    this.cacheControl = cacheControl;
    this.vary = vary;
    this.cookies = List.copyOf(cookies);
    this.accelBuffering = accelBuffering;
    this.contentLength = contentLength;
    this.streamed = streamed;
    this.changed = changed;
    this.warn = warn;
    this.redirect = redirect;
  }

  /** The page as it is (no call made, or a failure), its length known */
  static PipedPage whole(byte[] body, boolean changed) {
    return new PipedPage(
        body, body.length, null, null, null, null, List.of(), null, body.length, false, changed, null, null);
  }

  /** The JSON form's page, its headers to change, its length known */
  static PipedPage whole(byte[] body, String cacheControl, String vary, List<String> cookies) {
    return new PipedPage(
        body, body.length, null, null, cacheControl, vary, cookies, null, body.length, false, true, null, null);
  }

  /** An island's redirect in place of the page: never stored, the answer's cookies, no body */
  static PipedPage redirected(String location, List<String> cookies) {
    return new PipedPage(
        new byte[0], 0, null, null, "no-store", null, cookies, null, 0, false, true, null, location);
  }

  /**
   * Where an island redirected, the page's own redirect with {@link MarinerConfig#islandRedirects}: send a {@code 302}
   * with this {@code Location} as it is, without the headers that say what the page's body is; the body is empty.
   * Null: a page
   */
  public String redirect() {
    return redirect;
  }

  /** The {@code Cache-Control} to set; null: unchanged */
  public String cacheControl() {
    return cacheControl;
  }

  /** The whole {@code Vary} to set (the page's names and the answer's); null: unchanged */
  public String vary() {
    return vary;
  }

  /** {@code Set-Cookie} values to append after the page's own */
  public List<String> cookies() {
    return cookies;
  }

  /** The {@code X-Accel-Buffering} to set ({@code no} on a streamed page); null: none */
  public String accelBuffering() {
    return accelBuffering;
  }

  /**
   * The body's {@code Content-Length}: the page's, or the answer's when Mariner sends one (a buffered page) and the
   * page is UTF-8; -1 when none is known (streamed, or written back in the page's charset: the server chunks it)
   */
  public long contentLength() {
    return contentLength;
  }

  /** The answer streams (Mariner sent no {@code Content-Length}): each part is flushed as it comes */
  public boolean streamed() {
    return streamed;
  }

  /** Whether the body is not the one given */
  public boolean changed() {
    return changed;
  }

  /**
   * The body to {@code out}: the first part, then the rest as it arrives (flushed after each part when it streams),
   * then this page closed. An answer that breaks off after the first part: one warning, what came flushed, then a
   * {@link PageEndpointException}: let it propagate, so the server aborts the response and the visitor (and any
   * cache) sees it incomplete. A failing {@code out} (the visitor gone) throws its own exception.
   */
  public void writeTo(OutputStream out) throws IOException {
    try {
      out.write(first, 0, firstLength);
      if (rest == null) {
        return;
      }
      if (streamed) {
        out.flush();
      }
      byte[] buffer = first.length >= PART_SIZE && recoder == null ? first : new byte[PART_SIZE];
      for (; ; ) {
        int read;
        try {
          read = rest.read(buffer);
        } catch (IOException error) {
          String reason = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
          if (warn != null) {
            warn.accept("Mariner: the page endpoint's answer broke off, the page is cut short: " + reason);
          }
          // What came goes out before the server aborts the response
          out.flush();
          throw new PageEndpointException("the page endpoint's answer broke off (" + reason + ")", error);
        }
        if (read < 0) {
          if (recoder != null) {
            out.write(recoder.finish());
          }
          return;
        }
        if (recoder == null) {
          out.write(buffer, 0, read);
        } else {
          out.write(recoder.part(buffer, 0, read));
        }
        if (streamed && !pending()) {
          out.flush();
        }
      }
    } finally {
      close();
    }
  }

  /** More of the answer is at hand: the part goes on (one flush per part, not per read) */
  private boolean pending() {
    try {
      return rest.available() > 0;
    } catch (IOException error) {
      return false;
    }
  }

  /** The body read whole: the page as far as it came when the answer broke off (one warning); never throws */
  public byte[] readAll() {
    if (rest == null) {
      return first;
    }
    ByteArrayOutputStream out =
        new ByteArrayOutputStream((int) Math.min(Math.max(firstLength, contentLength), 8 * 1024 * 1024));
    try {
      writeTo(out);
    } catch (IOException error) {
      // Broke off: what came
    }
    return out.toByteArray();
  }

  /** Ends the call (what is left of the answer unread) */
  @Override
  public void close() {
    if (rest != null) {
      PageClient.close(rest);
    }
  }
}
