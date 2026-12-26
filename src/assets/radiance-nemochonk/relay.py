# Socket Unix → 127.0.0.1:port, dans la bulle (serve.sh). Un côté fermé ferme l'autre.
import asyncio
import os
import sys

sock, port = sys.argv[1], int(sys.argv[2])


async def pipe(reader, writer):
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    except OSError:
        pass
    finally:
        writer.close()


async def connect(reader, writer):
    try:
        upstream_reader, upstream_writer = await asyncio.open_connection("127.0.0.1", port)
    except OSError:  # le moteur charge encore
        writer.close()
        return
    await asyncio.gather(pipe(reader, upstream_writer), pipe(upstream_reader, writer))


async def main():
    if os.path.exists(sock):
        os.unlink(sock)
    server = await asyncio.start_unix_server(connect, sock)
    await server.serve_forever()


asyncio.run(main())
